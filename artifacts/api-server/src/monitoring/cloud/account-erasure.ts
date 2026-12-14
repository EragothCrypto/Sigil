import { withCloudAccountTransaction, type ConnectCloud } from './account-transaction.js';

export const CLOUD_ERASE_CONFIRMATION = 'erase-cloud-account-v1';

export function createCloudAccountEraser(connect: ConnectCloud) {
  return async function eraseAccount(accountId: string) {
    return withCloudAccountTransaction(connect, accountId, true, async client => {
      const {rows} = await client.query('DELETE FROM sigil_cloud.accounts WHERE id = $1 RETURNING id', [accountId]);
      if (!rows.length) return;
      // The restore manifest must be copied to a separately governed recovery plane before any restore.
      await client.query('INSERT INTO sigil_cloud.account_erasures (account_id) VALUES ($1) ON CONFLICT DO NOTHING', [accountId]);
    });
  };
}
