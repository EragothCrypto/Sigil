import { cloudAccountId, withCloudAccountTransaction, type ConnectCloud } from '../cloud/account-transaction.js';

type ItemKey = {cluster: 'devnet' | 'mainnet-beta'; ruleId: string; version: string};
type RehearsalFailure = {phase: 'initial' | 'reminder'; reason: 'permanent' | 'unknown' | 'retry_limit' | 'expired'};
type Inbox = {optedIn: boolean; truncated: boolean; items: (ItemKey & {
  kind: string; state: string; observedAt: string; acknowledgedAt: string | null; rehearsalFailures?: RehearsalFailure[];
})[]};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function parseInboxOptIn(input: unknown): boolean | null {
  return record(input) && Object.keys(input).length === 1 && typeof input.optIn === 'boolean' ? input.optIn : null;
}

export function parseInboxItemKey(input: unknown): ItemKey | null {
  if (!record(input) || Object.keys(input).length !== 3 || (input.cluster !== 'devnet' && input.cluster !== 'mainnet-beta') ||
      typeof input.ruleId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(input.ruleId) || typeof input.version !== 'string' ||
      !/^[1-9][0-9]{0,18}$/.test(input.version) || BigInt(input.version) > 9223372036854775807n) return null;
  return {cluster: input.cluster, ruleId: input.ruleId, version: input.version};
}

export function createInboxStore(connect: ConnectCloud, {deliveryRehearsal = false} = {}) {
  const readSql = deliveryRehearsal === true
    ? 'SELECT sigil_cloud.read_own_inbox_rehearsal($1) AS inbox'
    : 'SELECT sigil_cloud.read_own_inbox($1) AS inbox';
  return {
    async read(accountId: string, watchId: string) {
      if (!cloudAccountId.test(watchId)) return null;
      return withCloudAccountTransaction(connect, accountId, false, async client => {
        const {rows} = await client.query<{inbox: Inbox | null}>(readSql, [watchId]);
        return rows[0]?.inbox ?? null;
      });
    },
    async exportPage(accountId: string, watchId: string, cursor: ItemKey | null) {
      if (!cloudAccountId.test(watchId)) return null;
      return withCloudAccountTransaction(connect, accountId, false, async client => {
        const {rows} = await client.query<{archive: Record<string, unknown> | null}>(
          "SELECT sigil_cloud.export_own_inbox($1,NULLIF($2,''),NULLIF($3,''),NULLIF($4,'')::bigint) AS archive",
          [watchId, cursor?.cluster ?? '', cursor?.ruleId ?? '', cursor?.version ?? '']);
        return rows[0]?.archive ?? null;
      });
    },
    async setOptIn(accountId: string, watchId: string, optIn: boolean) {
      if (!cloudAccountId.test(watchId)) return false;
      return withCloudAccountTransaction(connect, accountId, true, async client => {
        const {rows} = await client.query<{ok: boolean}>('SELECT sigil_cloud.set_own_inbox_opt_in($1,$2) AS ok', [watchId, String(optIn)]);
        return rows[0]?.ok === true;
      });
    },
    async ack(accountId: string, watchId: string, item: ItemKey) {
      if (!cloudAccountId.test(watchId)) return false;
      return withCloudAccountTransaction(connect, accountId, true, async client => {
        const {rows} = await client.query<{ok: boolean}>('SELECT sigil_cloud.ack_own_inbox($1,$2,$3,$4) AS ok',
          [watchId, item.cluster, item.ruleId, item.version]);
        return rows[0]?.ok === true;
      });
    },
  };
}
