import { cloudAccountId, withCloudAccountTransaction, type ConnectCloud } from '../cloud/account-transaction.js';

export function createMonitoringHistory(connect: ConnectCloud) {
  return async (accountId: string, watchId: string) => {
    if (!cloudAccountId.test(watchId)) return null;
    return withCloudAccountTransaction(connect, accountId, false, async client => {
      const {rows} = await client.query<{history: Record<string, unknown> | null}>(
        'SELECT sigil_cloud.own_monitoring_history($1) AS history', [watchId]);
      return rows[0]?.history ?? null;
    });
  };
}
