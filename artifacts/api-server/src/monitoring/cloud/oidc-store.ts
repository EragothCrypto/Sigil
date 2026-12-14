import type { OidcAttempt, OidcRepository } from './oidc-flow.js';

type Query = <T>(sql: string, params: readonly string[]) => Promise<{rows: T[]}>;

export function createOidcStore(query: Query, now = Date.now): OidcRepository {
  return {
    async save(digest, attempt) {
      await query(`DELETE FROM sigil_cloud.oidc_attempts WHERE digest IN (
        SELECT digest FROM sigil_cloud.oidc_attempts WHERE expires_at <= $1 ORDER BY expires_at LIMIT 100)`,
        [new Date(now()).toISOString()]);
      await query('INSERT INTO sigil_cloud.oidc_attempts (digest, state, nonce, verifier, expires_at) VALUES ($1, $2, $3, $4, $5)',
        [digest, attempt.state, attempt.nonce, attempt.verifier, new Date(attempt.expiresAt).toISOString()]);
    },
    async consume(digest, state, time) {
      const {rows: [attempt]} = await query<Omit<OidcAttempt, 'expiresAt'> & {expiresAt: Date}>(
        `DELETE FROM sigil_cloud.oidc_attempts WHERE digest = $1 AND state = $2 AND expires_at > $3
          RETURNING state, nonce, verifier, expires_at AS "expiresAt"`, [digest, state, new Date(time).toISOString()]);
      return attempt ? {...attempt, expiresAt: attempt.expiresAt.getTime()} : null;
    },
    async accountFor(identity) {
      const params = [identity.issuer, identity.subject];
      const {rows: [created]} = await query<{id: string}>(
        `INSERT INTO sigil_cloud.accounts (oidc_issuer, oidc_subject) VALUES ($1, $2)
          ON CONFLICT (oidc_issuer, oidc_subject) DO NOTHING RETURNING id`, params);
      if (created) return created.id;
      const {rows: [existing]} = await query<{id: string}>(
        'SELECT id FROM sigil_cloud.accounts WHERE oidc_issuer = $1 AND oidc_subject = $2', params);
      if (!existing) throw new Error('staging_account_unavailable');
      return existing.id;
    },
  };
}
