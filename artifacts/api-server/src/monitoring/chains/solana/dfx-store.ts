import { cloudAccountId, withCloudAccountTransaction, type ConnectCloud } from '../../cloud/account-transaction.js';
import { scanDfxReport } from './dfx-report.js';
import { DFX_SCOPE } from './dfx-position.js';
import { validSolanaAddress } from './wallet-state.js';

type Acquisition = {wallet: string; epoch: string; includeHistory: boolean};

export function createDfxStore(connect: ConnectCloud, scan: typeof scanDfxReport = scanDfxReport) {
  const acquire = (accountId: string, watchId: string) => withCloudAccountTransaction(connect, accountId, false, async client => {
    const {rows} = await client.query<Acquisition>('SELECT * FROM sigil_cloud.own_dfx_acquisition($1)', [watchId]);
    return rows[0] ?? null;
  });
  return {
    async exportArchive(accountId: string, watchId: string) {
      if (!cloudAccountId.test(watchId)) return null;
      return withCloudAccountTransaction(connect, accountId, false, async client => {
        const {rows} = await client.query<{archive: Record<string, unknown> | null}>(
          'SELECT sigil_cloud.export_own_dfx($1) AS archive', [watchId]);
        return rows[0]?.archive ?? null;
      });
    },
    async setConsent(accountId: string, watchId: string, enabled: boolean, includeHistory: boolean) {
      if (!cloudAccountId.test(watchId) || typeof enabled !== 'boolean' || typeof includeHistory !== 'boolean' ||
          (!enabled && includeHistory)) return false;
      return withCloudAccountTransaction(connect, accountId, true, async client => {
        const {rows} = await client.query<{applied: boolean}>('SELECT sigil_cloud.set_own_dfx_consent($1,$2,$3) AS applied',
          [watchId, String(enabled), String(includeHistory)]);
        return rows[0]?.applied === true;
      });
    },
    async capture(accountId: string, watchId: string, signal?: AbortSignal) {
      if (!cloudAccountId.test(watchId) || signal?.aborted) return null;
      const acquisition = await acquire(accountId, watchId);
      if (!acquisition || signal?.aborted || !validSolanaAddress(acquisition.wallet) ||
          !cloudAccountId.test(acquisition.epoch) || typeof acquisition.includeHistory !== 'boolean') return null;
      const report = await scan({wallet: acquisition.wallet, cluster: DFX_SCOPE.cluster}, {
        includeHistory: acquisition.includeHistory, signal,
      });
      const current = report.current;
      if (signal?.aborted) return null;
      if (report.wallet !== acquisition.wallet || report.network !== DFX_SCOPE.cluster || report.scope.version !== DFX_SCOPE.version) {
        throw new Error('dfx_report_scope_mismatch');
      }
      if (current.state === 'incomplete' || current.state === 'unsupported') {
        const latest = await acquire(accountId, watchId);
        return latest?.epoch === acquisition.epoch && latest.wallet === acquisition.wallet && !signal?.aborted
          ? {report, stored: false} : null;
      }
      const {evidence, position} = current;
      const relevant = report.history?.observed.filter(item =>
        item.slot >= evidence.deploymentSlot && item.slot <= evidence.accountSlot).slice(0, 3) ?? [];
      const coverage = report.history && report.history.observed.length !== relevant.length ? 'partial'
        : report.history?.coverage ?? 'not_requested';
      const stored = await withCloudAccountTransaction(connect, accountId, true, async client => {
        if (signal?.aborted) return false;
        const {rows} = await client.query<{applied: boolean}>(`
          SELECT sigil_cloud.persist_own_dfx_snapshot($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) AS applied
        `, [
          watchId, acquisition.epoch, acquisition.wallet,
          String(evidence.accountSlot), String(evidence.anchorSlot), String(evidence.deploymentReadSlot), String(evidence.deploymentSlot),
          current.state, position.balanceRaw, position.frozenRaw, String(position.accountCount), coverage,
          JSON.stringify(relevant.map(item => ({slot: item.slot, signature: item.signature, invocation: item.invocation}))),
        ]);
        return rows[0]?.applied === true;
      });
      // A concurrent opt-out or superseded version does not expose a report from the closed scope.
      return stored && !signal?.aborted ? {report, stored} : null;
    },
  };
}
