import type {WalletLease} from './wallet-queue.js';

export function createLocalScanAdmission(query: (statement: string, params: readonly string[]) =>
  Promise<{rows: Record<string, unknown>[]}>) {
  return async ({watchId, fence}: WalletLease) => {
    const {rows} = await query('SELECT sigil_cloud.reserve_local_scan($1,$2) AS admission', [watchId, fence]);
    const admission = rows.length === 1 ? rows[0]?.admission : null;
    return admission === 'reserved' || admission === 'stale' || admission === 'cooldown' ? admission : 'unavailable';
  };
}
