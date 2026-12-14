import { cloudAccountId, withCloudAccountTransaction, type ConnectCloud } from '../cloud/account-transaction.js';

const position = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) &&
  BigInt(value) <= 9223372036854775807n;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function parseMonitoringExport(input: unknown): string[] | null {
  if (!record(input) || Object.keys(input).some(key => key !== 'section' && key !== 'cursor') ||
      (input.section !== 'snapshots' && input.section !== 'correlations')) return null;
  if (input.cursor === undefined || input.cursor === null) return [input.section, '', '', ''];
  if (!record(input.cursor)) return null;
  const cursor = input.cursor;
  if (input.section === 'snapshots') {
    return Object.keys(cursor).length === 1 && position(cursor.fence) ? [input.section, '', '', cursor.fence] : null;
  }
  return Object.keys(cursor).length === 3 && (cursor.cluster === 'devnet' || cursor.cluster === 'mainnet-beta') &&
    typeof cursor.ruleId === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(cursor.ruleId) && position(cursor.version)
    ? [input.section, cursor.cluster, cursor.ruleId, cursor.version] : null;
}

export function createMonitoringExport(connect: ConnectCloud) {
  return async (accountId: string, watchId: string, params: string[]) => {
    if (!cloudAccountId.test(watchId)) return null;
    return withCloudAccountTransaction(connect, accountId, false, async client => {
      const {rows} = await client.query<{archive: Record<string, unknown> | null}>(
        "SELECT sigil_cloud.own_monitoring_export($1,$2,NULLIF($3,''),NULLIF($4,''),NULLIF($5,'')::bigint) AS archive", [watchId, ...params]);
      return rows[0]?.archive ?? null;
    });
  };
}
