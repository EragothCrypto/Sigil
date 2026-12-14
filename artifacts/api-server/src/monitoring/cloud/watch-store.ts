import { CLOUD_WATCH_CONSENT_VERSION, MAX_CLOUD_WATCHES, parseWatchLabel, parseWatchOrder, parseWatchSelection, type WatchOrder } from './watch-contract.js';
import { cloudAccountId as uuid, withCloudAccountTransaction, type CloudWatchConnection, type ConnectCloud } from './account-transaction.js';
import {readLocalEntitlementPolicy} from './entitlements.js';
type AccountRow = {id: string; createdAt: Date; watchOrder: WatchOrder};
type WatchRow = {id: string; chain: string; address: string; label: string; consentVersion: string; consentedAt: Date};
type Refusal = 'bad_account' | 'bad_selection' | 'bad_watch' | 'bad_preferences' | 'account_unavailable' | 'watch_limit' | 'entitlement_unavailable';
export class CloudWatchRefusal extends Error {
  constructor(public readonly code: Refusal) { super(code); }
}

const fields = 'id, chain, address, label, consent_version AS "consentVersion", consented_at AS "consentedAt"';
const serialize = (row: WatchRow) => ({...row, consentedAt: row.consentedAt.toISOString()});
const identity = (watch: {chain: string; address: string}) => `${watch.chain}:${watch.address}`;

export function createCloudWatchStore(connect: ConnectCloud,{localEntitlements=false}={}) {
  // This ID must come from verified server session state, never from a request body or query.
  async function scoped<T>(accountId: string, operation: (client: CloudWatchConnection, account: AccountRow) => Promise<T>,
    write = false): Promise<T> {
    if (!uuid.test(accountId)) throw new CloudWatchRefusal('bad_account');
    return withCloudAccountTransaction(connect, accountId, write, async client => {
      const {rows: [account]} = await client.query<AccountRow>(
        'SELECT id, created_at AS "createdAt", watch_order AS "watchOrder" FROM sigil_cloud.accounts WHERE id = $1', [accountId]);
      if (!account) throw new CloudWatchRefusal('account_unavailable');
      return operation(client, account);
    });
  }

  async function selected(client: CloudWatchConnection, accountId: string) {
    const {rows} = await client.query<WatchRow>(
      `SELECT ${fields} FROM sigil_cloud.watches WHERE account_id = $1 ORDER BY consented_at DESC, id LIMIT ${MAX_CLOUD_WATCHES + 1}`,
      [accountId]);
    if (rows.length > MAX_CLOUD_WATCHES) throw new CloudWatchRefusal('watch_limit');
    return rows;
  }

  return {
    consentVersion: CLOUD_WATCH_CONSENT_VERSION,
    async entitlements(accountId:string) {
      if (!localEntitlements) return null;
      return scoped(accountId,async client=>{
        const walletCount=(await selected(client,accountId)).length;
        const policy=await readLocalEntitlementPolicy(client);
        return {...policy,walletCount};
      });
    },
    list(accountId: string) {
      return scoped(accountId, async client => (await selected(client, accountId)).map(serialize));
    },
    async importSelected(accountId: string, input: unknown) {
      const selection = parseWatchSelection(input);
      if (!selection) throw new CloudWatchRefusal('bad_selection');
      return scoped(accountId, async client => {
        const existing = await selected(client, accountId);
        const keys = new Set(existing.map(identity));
        const pending = selection.watches.filter(watch => !keys.has(identity(watch)));
        if (existing.length + pending.length > MAX_CLOUD_WATCHES) throw new CloudWatchRefusal('watch_limit');
        if (localEntitlements && pending.length>0) {
          const policy=await readLocalEntitlementPolicy(client).catch(()=>null);
          if (policy?.state!=='ready') throw new CloudWatchRefusal('entitlement_unavailable');
          if (existing.length+pending.length>policy.walletLimit) throw new CloudWatchRefusal('watch_limit');
        }
        for (const watch of pending) {
          await client.query(`INSERT INTO sigil_cloud.watches (account_id, chain, address, label, consent_version)
            VALUES ($1, $2, $3, $4, $5) ON CONFLICT (account_id, chain, address) DO NOTHING`,
            [accountId, watch.chain, watch.address, watch.label, selection.consentVersion]);
        }
        return (await selected(client, accountId)).map(serialize);
      }, true);
    },
    async rename(accountId: string, id: string, value: unknown) {
      const label = parseWatchLabel(value);
      if (!uuid.test(id) || label === null) throw new CloudWatchRefusal('bad_watch');
      return scoped(accountId, async client => {
        const {rows: [row]} = await client.query<WatchRow>(
          `UPDATE sigil_cloud.watches SET label = $3 WHERE account_id = $1 AND id = $2 RETURNING ${fields}`,
          [accountId, id, label]);
        return row ? serialize(row) : null;
      }, true);
    },
    async remove(accountId: string, id: string) {
      if (!uuid.test(id)) throw new CloudWatchRefusal('bad_watch');
      return scoped(accountId, async client => {
        const {rows} = await client.query('DELETE FROM sigil_cloud.watches WHERE account_id = $1 AND id = $2 RETURNING id', [accountId, id]);
        if (!rows.length) return false;
        // Keep an opaque recovery marker in the same transaction as the removal.
        await client.query('INSERT INTO sigil_cloud.watch_removals (watch_id, account_id) VALUES ($2, $1) ON CONFLICT DO NOTHING', [accountId, id]);
        return true;
      }, true);
    },
    preferences(accountId: string) {
      return scoped(accountId, async (_client, account) => ({watchOrder: account.watchOrder}));
    },
    updatePreferences(accountId: string, input: unknown) {
      const watchOrder = parseWatchOrder(input);
      if (!watchOrder) throw new CloudWatchRefusal('bad_preferences');
      return scoped(accountId, async client => {
        const {rows: [row]} = await client.query<{watchOrder: WatchOrder}>(
          'UPDATE sigil_cloud.accounts SET watch_order = $2 WHERE id = $1 RETURNING watch_order AS "watchOrder"', [accountId, watchOrder]);
        if (!row) throw new CloudWatchRefusal('account_unavailable');
        return {watchOrder: row.watchOrder};
      }, true);
    },
    exportAccount(accountId: string) {
      return scoped(accountId, async (client, account) => ({
        version: 'cloud-watch-export-v2' as const,
        account: {id: account.id, createdAt: account.createdAt.toISOString()},
        preferences: {watchOrder: account.watchOrder},
        watches: (await selected(client, accountId)).map(serialize),
      }));
    },
  };
}
