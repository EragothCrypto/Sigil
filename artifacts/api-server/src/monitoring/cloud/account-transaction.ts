export type CloudWatchConnection = {
  query: <T extends Record<string, unknown>>(sql: string, params?: readonly string[]) => Promise<{rows: T[]}>;
  release: (destroy?: boolean) => void;
};

export const cloudAccountId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export type ConnectCloud = () => Promise<CloudWatchConnection>;

export async function withCloudAccountTransaction<T>(connect: ConnectCloud, accountId: string, write: boolean,
  operation: (client: CloudWatchConnection) => Promise<T>): Promise<T> {
  if (!cloudAccountId.test(accountId)) throw new Error('invalid_cloud_account');
  const client = await connect();
  let begun = false;
  let discard = false;
  try {
    await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    begun = true;
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT set_config('sigil_cloud.account_id', $1, true)", [accountId]);
    if (write) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1101))', [accountId]);
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if (begun) {
      try { await client.query('ROLLBACK'); }
      catch { discard = true; }
    } else discard = true;
    throw error;
  } finally { client.release(discard); }
}
