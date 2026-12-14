import type { CloudSessionRecord, CloudSessionRepository } from './session.js';

type SessionRow = {accountId: string; authenticatedAt: Date; issuedAt: Date; expiresAt: Date};
type SessionQuery = <T>(sql: string, params: readonly string[]) => Promise<{rows: T[]}>;
const digestPattern = /^[A-Za-z0-9_-]{43}$/;
function requireDigest(value: string) {
  if (!digestPattern.test(value)) throw new Error('invalid_cloud_session_digest');
}

// Inject only a dedicated session-role connection, never the scanner pool.
export function createCloudSessionStore(query: SessionQuery): CloudSessionRepository {
  return {
    async save(digest: string, record: CloudSessionRecord) {
      requireDigest(digest);
      await query(`INSERT INTO sigil_cloud.sessions (digest, account_id, authenticated_at, issued_at, expires_at)
        VALUES ($1, $2, $3, $4, $5)`, [digest, record.accountId, new Date(record.authenticatedAt).toISOString(),
        new Date(record.issuedAt).toISOString(), new Date(record.expiresAt).toISOString()]);
    },
    async find(digest: string) {
      requireDigest(digest);
      const {rows: [row]} = await query<SessionRow>(`SELECT account_id AS "accountId", authenticated_at AS "authenticatedAt",
        issued_at AS "issuedAt", expires_at AS "expiresAt" FROM sigil_cloud.sessions WHERE digest = $1`, [digest]);
      return row ? {accountId: row.accountId, authenticatedAt: row.authenticatedAt.getTime(),
        issuedAt: row.issuedAt.getTime(), expiresAt: row.expiresAt.getTime()} : null;
    },
    async revoke(digest: string) {
      requireDigest(digest);
      await query('DELETE FROM sigil_cloud.sessions WHERE digest = $1', [digest]);
    },
  };
}
