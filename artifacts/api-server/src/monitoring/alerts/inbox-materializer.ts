import type { CloudWatchConnection, ConnectCloud } from '../cloud/account-transaction.js';
import { decidePrivateAlert } from './alert-policy.js';

type Transition = Parameters<typeof decidePrivateAlert>[0];
type Candidate = Pick<Transition, 'watchId' | 'cluster' | 'ruleId' | 'version'>;
type Evidence = {kind: Transition['kind']; status: Transition['status']; superseded: boolean;
  revisionCurrent: boolean; comparableFresh: boolean; inboxOptIn: boolean; previouslyShown: boolean};

async function materialize(client: CloudWatchConnection, candidate: Candidate) {
  const {watchId, cluster, ruleId, version} = candidate;
  const key = [watchId, cluster, ruleId, version];
  // The future preference writer must use the same watch lock. The rule and
  // snapshot locks match the P12 publisher/correlator ordering.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1301))', [watchId]);
  await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 1204))', [cluster + ':' + ruleId]);
  const {rows: [snapshot]} = await client.query<{fence: string}>(`SELECT fence::text FROM sigil_cloud.wallet_snapshots
    WHERE watch_id=$1 AND cluster=$2 FOR NO KEY UPDATE`, [watchId, cluster]);
  if (!snapshot) return false;

  const {rows: [event]} = await client.query<Evidence>(`
    SELECT o.event_kind AS kind,v.status,o.superseded_at IS NOT NULL AS superseded,
      (r.sequence=o.revision AND h.revision=o.revision AND h.status=v.status AND h.matches=v.matches) AS "revisionCurrent",
      (h.snapshot_fence=s.fence AND s.captured_at BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp()) AS "comparableFresh",
      (p.watch_id IS NOT NULL AND o.created_at>=p.opted_in_at) AS "inboxOptIn",
      EXISTS (SELECT 1 FROM sigil_cloud.inbox_items i WHERE i.watch_id=o.watch_id AND i.cluster=o.cluster
        AND i.threat_id=o.threat_id AND i.version<o.version) AS "previouslyShown"
    FROM sigil_cloud.delegate_exposure_outbox o
    JOIN sigil_cloud.delegate_exposure_versions v USING (watch_id,cluster,threat_id,version)
    JOIN sigil_cloud.delegate_exposure_heads h USING (watch_id,cluster,threat_id)
    JOIN sigil_cloud.delegate_threat_heads r USING (cluster,threat_id)
    JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=o.watch_id
    LEFT JOIN sigil_cloud.inbox_opt_ins p ON p.watch_id=o.watch_id
    WHERE (o.watch_id,o.cluster,o.threat_id,o.version)=($1,$2,$3,$4)
      AND o.created_at>=statement_timestamp()-interval '30 days'`, key);
  if (!event) return false;
  const {rows} = await client.query(`INSERT INTO sigil_cloud.inbox_outbox_handled(watch_id,cluster,threat_id,version)
    VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING version`, key);
  if (!rows.length) return false;
  const decision = decidePrivateAlert({...candidate, ...event}, {...event, watchAuthorized: true});
  if (decision.action === 'skip') return false;
  await client.query(`INSERT INTO sigil_cloud.inbox_items(watch_id,cluster,threat_id,version,kind,observed_at)
    SELECT watch_id,cluster,threat_id,version,$5,created_at FROM sigil_cloud.delegate_exposure_outbox
    WHERE (watch_id,cluster,threat_id,version)=($1,$2,$3,$4)`, [...key, decision.kind]);
  await client.query(`UPDATE sigil_cloud.inbox_items SET replaced_at=clock_timestamp()
    WHERE (watch_id,cluster,threat_id)=($1,$2,$3) AND version<$4 AND replaced_at IS NULL`, key);
  return true;
}

export function createInboxMaterializer(connect: ConnectCloud, {requireActivePilot = false} = {}) {
  return async (limit: number) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('invalid_inbox_batch');
    const client = await connect();
    let discard = false;
    try {
      const {rows} = await client.query<Candidate>(`
        SELECT o.watch_id AS "watchId",o.cluster,o.threat_id AS "ruleId",o.version::text
        FROM sigil_cloud.delegate_exposure_outbox o JOIN sigil_cloud.inbox_opt_ins p ON p.watch_id=o.watch_id
        WHERE o.cluster='devnet' AND o.superseded_at IS NULL AND o.created_at>=p.opted_in_at
          AND o.created_at>=statement_timestamp()-interval '30 days' AND NOT EXISTS (
          SELECT 1 FROM sigil_cloud.inbox_outbox_handled q WHERE (q.watch_id,q.cluster,q.threat_id,q.version)=(o.watch_id,o.cluster,o.threat_id,o.version))
        ORDER BY o.created_at,o.watch_id,o.cluster,o.threat_id,o.version LIMIT $1`, [String(limit)]);
      let recorded = 0;
      for (const candidate of rows) {
        await client.query('BEGIN');
        try {
          await client.query("SET LOCAL statement_timeout = '5s'");
          if (requireActivePilot) {
            const cadence = await client.query(`SELECT profile FROM sigil_cloud.staging_monitor_cadence
              WHERE profile='solana-staging' AND enabled FOR SHARE`);
            const budget = cadence.rows.length && await client.query(`SELECT profile FROM sigil_cloud.provider_budgets
              WHERE profile='solana-staging' AND enabled FOR SHARE`);
            if (!budget || !budget.rows.length) {
              await client.query('COMMIT');
              break;
            }
          }
          const inserted = await materialize(client, candidate);
          await client.query('COMMIT');
          if (inserted) recorded++;
        } catch (error) {
          try {await client.query('ROLLBACK');} catch {discard = true; throw error;}
          // An opt-out/retention cascade can win just before the foreign-key write.
          if ((error as {code?: string})?.code !== '23503') throw error;
        }
      }
      return {examined: rows.length, recorded};
    } finally {client.release(discard);}
  };
}
