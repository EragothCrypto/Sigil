import { withCloudAccountTransaction, type ConnectCloud } from '../cloud/account-transaction.js';

type Mode = 'paused' | 'synthetic_pilot';
type State = 'unsupported' | 'paused' | 'pending' | 'stale' | 'degraded' | 'current';
type StatusRow = {watchId: string; state: State; lastSuccessAt: Date | null; nextDueAt: Date | null};
type Health = {worker: 'paused' | 'not_seen' | 'stale' | 'recent_tick'; sources: {
  cluster: 'devnet' | 'mainnet-beta'; state: 'paused' | 'not_seen' | 'stale' | 'degraded' | 'recent';
}[]};

type Query = (statement: string, params?: string[]) => Promise<{rows: unknown[]}>;
export async function recordWorkerTick(query: Query) {
  await query(`INSERT INTO sigil_cloud.monitor_worker_health(profile,tick_at) VALUES ('solana-staging',clock_timestamp())
    ON CONFLICT(profile) DO UPDATE SET tick_at=greatest(monitor_worker_health.tick_at,excluded.tick_at)`);
}

export function createMonitoringStatus(connect: ConnectCloud, mode: Mode, {evmPilot = false} = {}) {
  return async (accountId: string) => withCloudAccountTransaction(connect, accountId, false, async client => {
    const {rows} = await client.query<StatusRow>(`
      SELECT watch_id AS "watchId", state, last_success_at AS "lastSuccessAt", next_due_at AS "nextDueAt"
      FROM ${evmPilot ? 'sigil_cloud.own_unified_monitoring_status($1,true)' : 'sigil_cloud.own_monitoring_status($1)'}
    `, [String(mode === 'synthetic_pilot')]);
    const {rows: [health]} = await client.query<{report: Health | null}>(
      'SELECT sigil_cloud.monitoring_health($1) AS report', [String(mode === 'synthetic_pilot')]);
    return {mode, health: health?.report ?? null, watches: rows.map(row => ({
      watchId: row.watchId, state: row.state, lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
      nextDueAt: row.nextDueAt?.toISOString() ?? null,
    }))};
  });
}
