import type { ConnectCloud } from '../cloud/account-transaction.js';
import type { SolanaCluster } from '../chains/solana/wallet-state.js';
import { readThreatCandidatePage, ruleKey } from './threat-fanout.js';
import { createDelegateCorrelator } from './delegate-correlator.js';

type WorkLease = {
  id: string; cluster: SolanaCluster; sequence: string;
  watchId: string; snapshotFence: string; workFence: string;
};
type Outcome = 'applied' | 'unchanged' | 'skipped' | 'failed';
const batchLimit = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > 20) throw new Error('invalid_delegate_candidate_page');
  return String(value);
};

export function createDurableThreatDispatch(connect: ConnectCloud) {
  async function run<T>(operation: (client: Awaited<ReturnType<ConnectCloud>>) => Promise<T>) {
    const client = await connect();
    try {return await operation(client);} finally {client.release();}
  }
  const dispatch = {
    async fanoutPage(id: string, cluster: SolanaCluster, sequence: string, limit: number) {
      const key = ruleKey(id, cluster, sequence);
      batchLimit(limit);
      const client = await connect();
      let discard = false;
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout = '5s'");
        await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 1204))', [cluster + ':' + id]);
        const {rows: [cursor]} = await client.query<{after: string | null; done: boolean}>(`
          SELECT c.after_watch AS "after", c.done FROM sigil_cloud.delegate_fanout_cursors c
          JOIN sigil_cloud.delegate_threat_heads h USING (cluster, threat_id, sequence)
          WHERE c.cluster=$1 AND c.threat_id=$2 AND c.sequence=$3 FOR UPDATE OF c SKIP LOCKED
        `, key);
        if (!cursor || cursor.done) {
          await client.query('COMMIT');
          return {status: cursor?.done ? 'done' as const : 'skipped' as const, queued: 0};
        }
        const ids = await readThreatCandidatePage((sql, params) => client.query(sql, params), key, cursor.after, limit);
        const {rows} = await client.query(`
          INSERT INTO sigil_cloud.delegate_correlation_work (watch_id, cluster, threat_id, sequence, requested_fence)
          SELECT s.watch_id, $1, $2, $3, s.fence FROM jsonb_array_elements_text($4::jsonb) AS ids(watch)
          JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=ids.watch::uuid AND s.cluster=$1
          ON CONFLICT DO NOTHING RETURNING watch_id
        `, [...key, JSON.stringify(ids)]);
        const done = ids.length < limit;
        await client.query(`
          UPDATE sigil_cloud.delegate_fanout_cursors SET after_watch=coalesce(nullif($4,'')::uuid,after_watch), done=$5
          WHERE cluster=$1 AND threat_id=$2 AND sequence=$3
        `, [...key, ids.at(-1) ?? '', String(done)]);
        await client.query('COMMIT');
        return {status: done ? 'done' as const : 'advanced' as const, queued: rows.length};
      } catch (error) {
        try {await client.query('ROLLBACK');} catch {discard = true;}
        throw error;
      } finally {client.release(discard);}
    },
    async drainSnapshot(limit: number) {
      return run(async client => {
        const {rows: [counts]} = await client.query<{processed: number; queued: number}>(`
          WITH picked AS (
            SELECT watch_id FROM sigil_cloud.delegate_snapshot_inbox
            ORDER BY queued_at,watch_id FOR UPDATE SKIP LOCKED LIMIT $1
          ), drained AS (
            DELETE FROM sigil_cloud.delegate_snapshot_inbox i USING picked p,sigil_cloud.wallet_snapshots s
            WHERE i.watch_id=p.watch_id AND i.watch_id=s.watch_id AND i.snapshot_fence=s.fence
            RETURNING i.watch_id
          ), snapshots AS MATERIALIZED (
            SELECT s.watch_id,s.cluster,s.fence,ARRAY(
              SELECT e.delegate FROM sigil_cloud.wallet_delegate_edges e WHERE e.watch_id=s.watch_id
            ) AS delegates
            FROM drained d JOIN sigil_cloud.wallet_snapshots s USING (watch_id)
          ), targets AS (
            SELECT s.watch_id,r.cluster,r.threat_id,r.sequence,s.fence FROM snapshots s
            JOIN sigil_cloud.delegate_threat_revisions r ON r.cluster=s.cluster AND r.state='confirmed' AND r.new_scope && s.delegates
            JOIN sigil_cloud.delegate_threat_heads h ON (h.cluster,h.threat_id,h.sequence)=(r.cluster,r.threat_id,r.sequence)
            UNION
            SELECT s.watch_id,e.cluster,e.threat_id,h.sequence,s.fence FROM snapshots s
            JOIN sigil_cloud.delegate_exposure_heads e ON e.watch_id=s.watch_id AND e.cluster=s.cluster
            JOIN sigil_cloud.delegate_threat_heads h ON h.cluster=e.cluster AND h.threat_id=e.threat_id
          ), enqueued AS (
            INSERT INTO sigil_cloud.delegate_correlation_work AS w (watch_id,cluster,threat_id,sequence,requested_fence)
            SELECT watch_id,cluster,threat_id,sequence,fence FROM targets ORDER BY cluster,threat_id,sequence,watch_id
            ON CONFLICT (cluster,threat_id,sequence,watch_id) DO UPDATE SET requested_fence=excluded.requested_fence,
              state=CASE WHEN w.state='leased' THEN w.state ELSE 'pending' END,
              attempts=CASE WHEN w.state='leased' THEN w.attempts ELSE 0 END,due_at=clock_timestamp()
            WHERE w.requested_fence < excluded.requested_fence
            RETURNING watch_id
          )
          SELECT (SELECT count(*)::int FROM drained) AS processed,(SELECT count(*)::int FROM enqueued) AS queued
        `, [batchLimit(limit)]);
        return counts;
      });
    },
    async claim(limit: number) {
      return run(async client => {
        const size = batchLimit(limit);
        // Exhausted leases on current work are terminal until a newer snapshot reopens them.
        await client.query(`
          WITH expired AS (
            SELECT cluster,threat_id,sequence,watch_id FROM sigil_cloud.delegate_correlation_work
            WHERE state='leased' AND attempts=3 AND lease_until<=statement_timestamp()
            ORDER BY lease_until FOR UPDATE SKIP LOCKED LIMIT $1
          )
          UPDATE sigil_cloud.delegate_correlation_work w
          SET state=CASE WHEN requested_fence>leased_snapshot_fence THEN 'pending' ELSE 'dead' END,
            attempts=CASE WHEN requested_fence>leased_snapshot_fence THEN 0 ELSE attempts END,
            lease_until=NULL,leased_snapshot_fence=NULL
          FROM expired e
          WHERE (w.cluster,w.threat_id,w.sequence,w.watch_id)=(e.cluster,e.threat_id,e.sequence,e.watch_id)
        `, [size]);
        const {rows} = await client.query<WorkLease>(`
          WITH picked AS (
            SELECT w.cluster,w.threat_id,w.sequence,w.watch_id,s.fence AS snapshot_fence
            FROM sigil_cloud.delegate_correlation_work w
            JOIN sigil_cloud.delegate_threat_heads h USING (cluster,threat_id,sequence)
            JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=w.watch_id AND s.cluster=w.cluster
            WHERE w.attempts<3 AND ((w.state='pending' AND w.due_at<=statement_timestamp())
              OR (w.state='leased' AND w.lease_until<=statement_timestamp()))
            ORDER BY w.due_at,w.watch_id,w.threat_id,w.sequence FOR UPDATE OF w SKIP LOCKED LIMIT $1
          )
          UPDATE sigil_cloud.delegate_correlation_work w SET state='leased',attempts=w.attempts+1,
            work_fence=w.work_fence+1,lease_until=clock_timestamp()+interval '60 seconds',leased_snapshot_fence=p.snapshot_fence
          FROM picked p WHERE (w.cluster,w.threat_id,w.sequence,w.watch_id)=(p.cluster,p.threat_id,p.sequence,p.watch_id)
          RETURNING w.cluster,w.threat_id AS id,w.sequence::text,w.watch_id AS "watchId",
            w.work_fence::text AS "workFence",p.snapshot_fence::text AS "snapshotFence"
        `, [size]);
        return rows;
      });
    },
    async settle(lease: WorkLease, outcome: Outcome) {
      if (!['applied','unchanged','skipped','failed'].includes(outcome)) throw new Error('invalid_delegate_work_outcome');
      return run(async client => {
        const {rows} = await client.query(`
          UPDATE sigil_cloud.delegate_correlation_work SET lease_until=NULL,leased_snapshot_fence=NULL,
            state=CASE WHEN requested_fence>$6 THEN 'pending' WHEN $7<>'failed' THEN 'done'
              WHEN attempts=3 THEN 'dead' ELSE 'pending' END,
            attempts=CASE WHEN requested_fence>$6 THEN 0 ELSE attempts END,
            due_at=clock_timestamp()+CASE WHEN requested_fence<=$6 AND $7='failed' THEN interval '5 seconds' ELSE interval '0' END
          WHERE cluster=$1 AND threat_id=$2 AND sequence=$3 AND watch_id=$4 AND work_fence=$5 AND leased_snapshot_fence=$6
            AND state='leased' AND lease_until>clock_timestamp()
          RETURNING watch_id
        `, [...ruleKey(lease.id, lease.cluster, lease.sequence), lease.watchId, lease.workFence, lease.snapshotFence, outcome]);
        return rows.length === 1;
      });
    },
  };
  const correlate = createDelegateCorrelator(connect);
  return {...dispatch, async consume(limit: number) {
    batchLimit(limit);
    const counts = {settled: 0, failed: 0};
    for (let index = 0; index < limit; index++) {
      const [lease] = await dispatch.claim(1);
      if (!lease) break;
      let outcome: Outcome;
      try {outcome = await correlate(lease);} catch {outcome = 'failed';}
      if (await dispatch.settle(lease, outcome)) {
        if (outcome === 'failed') counts.failed++;
        else counts.settled++;
      }
    }
    return counts;
  }};
}
