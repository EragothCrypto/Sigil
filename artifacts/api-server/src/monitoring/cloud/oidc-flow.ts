import { createHash, randomBytes } from 'node:crypto';
import type { createStagingOidcProvider, OidcChecks, VerifiedCloudIdentity } from './oidc-provider.js';
import type { createCloudSessions } from './session.js';

const OIDC_ATTEMPT_MS = 5 * 60 * 1000;
const opaque = /^[a-zA-Z0-9_-]{43}$/;
const digest = (token: string) => createHash('sha256').update('sigil-oidc-attempt-v1\0').update(token).digest('base64url');
export const OIDC_ATTEMPT_COOKIE = '__Host-sigil-oidc';
export type OidcAttempt = OidcChecks & {expiresAt: number};
export type OidcRepository = {
  save(digest: string, attempt: OidcAttempt): Promise<unknown>;
  consume(digest: string, state: string, now: number): Promise<OidcAttempt | null>;
  accountFor(identity: VerifiedCloudIdentity): Promise<string>;
};

export const OPERATOR_ATTEMPT_COOKIE = '__Host-sigil-operator-attempt';

export function oidcAttemptCookie(token: string | null, name: typeof OIDC_ATTEMPT_COOKIE | typeof OPERATOR_ATTEMPT_COOKIE = OIDC_ATTEMPT_COOKIE) {
  if (token !== null && !opaque.test(token)) throw new Error('invalid_staging_attempt');
  return `${name}=${token ?? ''}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${token ? OIDC_ATTEMPT_MS / 1000 : 0}`;
}

export function createOidcAttemptFlow({provider, repository, now = Date.now}: {
  provider: Awaited<ReturnType<typeof createStagingOidcProvider>>;
  repository: Pick<OidcRepository, 'save' | 'consume'>;
  now?: () => number;
}) {
  return {
    redirectUri: provider.redirectUri,
    async start() {
      const {authorizationUrl, ...checks} = await provider.begin();
      const browserToken = randomBytes(32).toString('base64url');
      await repository.save(digest(browserToken), {...checks, expiresAt: now() + OIDC_ATTEMPT_MS});
      return {authorizationUrl, browserToken};
    },
    async verify(rawQuery: string, browserToken: string | null) {
      if (!browserToken || !opaque.test(browserToken) || rawQuery.length > 4096) throw new Error('staging_login_failed');
      const params = new URLSearchParams(rawQuery);
      const state = params.get('state');
      if (!state || !opaque.test(state) || params.getAll('state').length !== 1 ||
          params.getAll('code').length !== 1 || !params.get('code') || params.has('error')) throw new Error('staging_login_failed');
      const checks = await repository.consume(digest(browserToken), state, now());
      if (!checks || checks.expiresAt <= now()) throw new Error('staging_login_failed');
      return provider.verify(rawQuery, checks);
    },
  };
}

export function createOidcFlow(options: {
  provider: Awaited<ReturnType<typeof createStagingOidcProvider>>;
  repository: OidcRepository;
  sessions: Pick<ReturnType<typeof createCloudSessions>, 'issue' | 'resolve' | 'revoke'>;
  now?: () => number;
}) {
  const {repository, sessions} = options;
  const flow = createOidcAttemptFlow(options);
  return {
    redirectUri: flow.redirectUri,
    start: flow.start,
    async finish(rawQuery: string, browserToken: string | null, priorToken: string | null) {
      const identity = await flow.verify(rawQuery, browserToken);
      const accountId = await repository.accountFor(identity);
      const previous = priorToken ? await sessions.resolve(priorToken) : null;
      if (previous) await sessions.revoke(previous);
      return sessions.issue(accountId, identity.authenticatedAt);
    },
  };
}
