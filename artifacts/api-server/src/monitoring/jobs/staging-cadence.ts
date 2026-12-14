import type {ConnectCloud} from '../cloud/account-transaction.js';

// The caller is an isolated worker process, never an HTTP request.
export function createStagingCadence(connect: ConnectCloud, clock = Date.now) {
  return async function tick() {
    const day = Math.floor(clock() / 86_400_000);
    if (!Number.isSafeInteger(day) || day <= 0) throw new Error('invalid_pilot_clock');
    const client = await connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '5s'");
      const {rows: [gate]} = await client.query<{generation: string}>(`
        SELECT last_generation::text AS generation FROM sigil_cloud.staging_monitor_cadence
        WHERE profile='solana-staging' AND enabled FOR UPDATE
      `);
      if (!gate || BigInt(gate.generation) > BigInt(day)) {
        await client.query('COMMIT');
        return 0;
      }
      const {rows} = await client.query(`
        INSERT INTO sigil_cloud.wallet_jobs AS job(watch_id,generation)
        SELECT cohort.watch_id,$1::bigint FROM sigil_cloud.staging_cadence_cohort() cohort
        WHERE EXISTS (SELECT 1 FROM sigil_cloud.provider_budgets WHERE profile='solana-staging' AND enabled)
        ORDER BY cohort.watch_id
        ON CONFLICT (watch_id) DO UPDATE SET generation=excluded.generation,state='queued',
          attempts=0,lease_until=NULL,due_at=clock_timestamp(),last_error=NULL
        WHERE job.state IN ('done','dead') AND job.generation<excluded.generation
        RETURNING watch_id
      `, [String(day)]);
      if (rows.length) await client.query(`
        UPDATE sigil_cloud.staging_monitor_cadence SET last_generation=$1 WHERE profile='solana-staging'
      `, [String(day)]);
      await client.query('COMMIT');
      return rows.length;
    } catch (error) {
      try {await client.query('ROLLBACK');} catch {discard = true;}
      const row = error as {code?: string; constraint?: string};
      if (row?.code === '23503' && row.constraint === 'wallet_job_watch_fk') return 0;
      throw error;
    } finally {client.release(discard);}
  };
}
