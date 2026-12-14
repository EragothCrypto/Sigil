import { cloudAccountId as uuid, type ConnectCloud } from '../cloud/account-transaction.js';
import type { SolanaCluster } from '../chains/solana/wallet-state.js';
import { ruleKey } from './threat-fanout.js';
import type { WalletSnapshot } from './wallet-queue.js';

type Candidate = {watchId: string; id: string; cluster: SolanaCluster; sequence: string; snapshotFence: string; workFence?: string};
type Matches = Omit<WalletSnapshot['evidence']['delegates'][number], 'balanceRaw' | 'spendableRaw'>[];
type Status = 'matched' | 'not_observed' | 'retracted';
type Event = 'opened' | 'changed' | 'corrected' | 'retracted' | 'no_longer_observed';
type Prior = {revision: string; snapshotFence: string | null; status: Status | 'unknown'; matches: Matches; scope: string[]};
const freshSeconds = 120;

export function createDelegateCorrelator(connectWorker: ConnectCloud) {
  return async function correlate(candidate: Candidate): Promise<'skipped' | 'unchanged' | 'applied'> {
    const {watchId, id, cluster, sequence, snapshotFence} = candidate;
    const key = ruleKey(id, cluster, sequence);
    if (!uuid.test(watchId) || typeof snapshotFence !== 'string' || !/^[1-9][0-9]{0,18}$/.test(snapshotFence) ||
        BigInt(snapshotFence) > 9223372036854775807n) throw new Error('invalid_delegate_snapshot_key');
    const client = await connectWorker();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '5s'");
      // Same key as the publisher; the snapshot lock serializes workers and pins evidence.
      await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 1204))', [cluster + ':' + id]);
      const result = await apply();
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {await client.query('ROLLBACK');} catch {discard = true;}
      throw error;
    } finally {client.release(discard);}

    async function apply(): Promise<'skipped' | 'unchanged' | 'applied'> {
      const {rows: [rule]} = await client.query<{state: 'confirmed' | 'retracted'; oldScope: string[]; newScope: string[]}>(`
        SELECT state, old_scope AS "oldScope", new_scope AS "newScope"
        FROM sigil_cloud.delegate_threat_heads JOIN sigil_cloud.delegate_threat_revisions USING (cluster, threat_id, sequence)
        WHERE cluster = $1 AND threat_id = $2 AND sequence = $3
      `, key);
      if (!rule) return 'skipped';
      const {rows: [snapshot]} = await client.query<{evidence: WalletSnapshot['evidence']}>(`
        SELECT evidence FROM sigil_cloud.wallet_snapshots
        WHERE watch_id = $1 AND cluster = $2 AND fence = $3 FOR NO KEY UPDATE
      `, [watchId, cluster, snapshotFence]);
      if (snapshot?.evidence.version !== 'solana-ordinary-delegates-v1') return 'skipped';
      if (candidate.workFence !== undefined) {
        if (!/^[1-9][0-9]{0,18}$/.test(candidate.workFence) || BigInt(candidate.workFence) > 9223372036854775807n) {
          throw new Error('invalid_delegate_work_fence');
        }
        const {rows} = await client.query(`
          SELECT watch_id FROM sigil_cloud.delegate_correlation_work
          WHERE cluster=$1 AND threat_id=$2 AND sequence=$3 AND watch_id=$4 AND work_fence=$5 AND leased_snapshot_fence=$6
            AND state='leased' AND lease_until > clock_timestamp()
          FOR UPDATE
        `, [...key, watchId, candidate.workFence, snapshotFence]);
        if (!rows.length) return 'skipped';
      }
      const {rows: [prior]} = await client.query<Prior>(`
        SELECT h.revision::text, h.snapshot_fence::text AS "snapshotFence", h.status, h.matches, r.new_scope AS scope
        FROM sigil_cloud.delegate_exposure_heads h
        JOIN sigil_cloud.delegate_threat_revisions r ON (r.cluster,r.threat_id,r.sequence) = (h.cluster,h.threat_id,h.revision)
        WHERE h.watch_id = $1 AND h.cluster = $2 AND h.threat_id = $3
      `, [watchId, cluster, id]);
      if (prior?.revision === sequence && prior.snapshotFence === snapshotFence) return 'unchanged';
      const delegates = snapshot.evidence.delegates;
      if (!prior && !delegates.some(item => rule.oldScope.includes(item.delegate) || rule.newScope.includes(item.delegate))) return 'skipped';
      if (rule.state === 'confirmed') {
        const {rows: [check]} = await client.query<{fresh: boolean}>(`
          SELECT captured_at BETWEEN clock_timestamp() - make_interval(secs => $2) AND clock_timestamp() AS fresh
          FROM sigil_cloud.wallet_snapshots WHERE watch_id = $1
        `, [watchId, String(freshSeconds)]);
        if (!check?.fresh) return 'skipped';
      }
      const matches: Matches = rule.state === 'retracted' ? [] : delegates
        .filter(item => rule.newScope.includes(item.delegate))
        .map(({account, mint, delegate, delegatedRaw, state}) => ({account, mint, delegate, delegatedRaw, state}));
      const status: Status = rule.state === 'retracted' ? 'retracted' : matches.length ? 'matched' : 'not_observed';
      const event: Event | null = prior?.status === 'matched'
        ? status === 'retracted' ? 'retracted' : status === 'not_observed'
          ? JSON.stringify(prior.scope) === JSON.stringify(rule.newScope) ? 'no_longer_observed' : 'corrected'
          : (matches.length !== prior.matches.length || matches.some((entry, index) =>
              Object.entries(entry).some(([key, value]) => prior.matches[index]?.[key as keyof typeof entry] !== value))) ? 'changed' : null
        : status === 'matched' ? 'opened' : null;
      const args = [watchId, cluster, id, sequence, snapshotFence, status, JSON.stringify(matches)];
      const {rows: [head]} = await client.query<{version: string}>(`
        INSERT INTO sigil_cloud.delegate_exposure_heads AS head (watch_id,cluster,threat_id,revision,snapshot_fence,status,matches)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (watch_id,cluster,threat_id) DO UPDATE SET revision=excluded.revision, snapshot_fence=excluded.snapshot_fence,
          status=excluded.status, matches=excluded.matches, version=head.version+1
        RETURNING version::text
      `, args);
      await client.query(`
        INSERT INTO sigil_cloud.delegate_exposure_versions (watch_id,cluster,threat_id,revision,snapshot_fence,status,matches,version)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      `, [...args, head.version]);
      if (event) {
        await client.query(`
          UPDATE sigil_cloud.delegate_exposure_outbox SET superseded_at=clock_timestamp()
          WHERE watch_id=$1 AND cluster=$2 AND threat_id=$3 AND superseded_at IS NULL
        `, args.slice(0, 3));
        await client.query(`
          INSERT INTO sigil_cloud.delegate_exposure_outbox (watch_id,cluster,threat_id,revision,version,event_kind)
          VALUES ($1,$2,$3,$4,$5,$6)
        `, [watchId, cluster, id, sequence, head.version, event]);
      }
      return 'applied';
    }
  };
}
