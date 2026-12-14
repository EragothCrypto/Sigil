import * as oidc from 'openid-client';
import { ADMIN_ASSURANCE, allowsAdminStatus } from './admin-policy.js';

export type OidcChecks = Readonly<{state: string; nonce: string; verifier: string}>;
export type VerifiedCloudIdentity = Readonly<{issuer: string; subject: string; authenticatedAt: number}>;
const OIDC_MAX_BYTES = 128 * 1024;
const CLOSED = 'staging_identity_unavailable';

function trustedUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error(CLOSED);
  return url;
}

async function boundedResponse(response: Response) {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > OIDC_MAX_BYTES) throw new Error(CLOSED);
      chunks.push(next.value);
    }
    return new Response(Buffer.concat(chunks), {status: response.status, headers: response.headers});
  } finally { await reader.cancel().catch(() => {}); }
}

export async function createStagingOidcProvider(options: {
  issuer: string; redirectUri: string; clientId: string; clientSecret: string; operatorStatusOnly?: true;
}, transport: oidc.CustomFetch = (url, init) => fetch(url, init)) {
  const issuer = trustedUrl(options.issuer);
  const redirect = trustedUrl(options.redirectUri);
  if (issuer.href !== options.issuer || redirect.href !== options.redirectUri || !options.clientId || !options.clientSecret) throw new Error(CLOSED);
  const request: oidc.CustomFetch = async (resource, init) => {
    const target = new URL(resource);
    if (target.origin !== issuer.origin || target.protocol !== 'https:' || target.username || target.password) throw new Error(CLOSED);
    return boundedResponse(await transport(target.href, {...init, redirect: 'manual'}));
  };
  const configuration = await oidc.discovery(issuer, options.clientId,
    {client_secret: options.clientSecret, id_token_signed_response_alg: 'RS256'},
    oidc.ClientSecretBasic(), {[oidc.customFetch]: request, timeout: 6});
  const metadata = configuration.serverMetadata();
  if (metadata.issuer !== issuer.href || !metadata.supportsPKCE('S256') ||
      !metadata.id_token_signing_alg_values_supported?.includes('RS256') ||
      [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri].some(endpoint =>
        !endpoint || trustedUrl(endpoint).origin !== issuer.origin)) throw new Error(CLOSED);
  oidc.enableNonRepudiationChecks(configuration);

  return {
    redirectUri: redirect.href,
    async begin(): Promise<OidcChecks & {authorizationUrl: string}> {
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      const authorizationUrl = oidc.buildAuthorizationUrl(configuration, {
        response_type: 'code', redirect_uri: redirect.href, scope: 'openid', state, nonce,
        code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        prompt: 'login', max_age: '0',
        ...(options.operatorStatusOnly ? {claims: JSON.stringify({id_token: {acr: {essential: true, values: [ADMIN_ASSURANCE]}}})} : {}),
      });
      return {state, nonce, verifier, authorizationUrl: authorizationUrl.href};
    },
    async verify(rawQuery: string, checks: OidcChecks): Promise<VerifiedCloudIdentity> {
      if (rawQuery.length > 4096) throw new Error(CLOSED);
      const callback = new URL(redirect.href);
      callback.search = rawQuery;
      const params = callback.searchParams;
      if (params.getAll('state').length !== 1 || params.getAll('code').length !== 1 ||
          params.get('state') !== checks.state || !params.get('code') || params.has('error')) throw new Error(CLOSED);
      const result = await oidc.authorizationCodeGrant(configuration, callback, {
        expectedState: checks.state, expectedNonce: checks.nonce, pkceCodeVerifier: checks.verifier, maxAge: 0,
      });
      const claims = result.claims();
      if (!claims || claims.iss !== issuer.href || typeof claims.sub !== 'string' ||
          !/^[\x21-\x7e]{1,255}$/.test(claims.sub) ||
          typeof claims.auth_time !== 'number' || !Number.isSafeInteger(claims.auth_time) ||
          claims.auth_time < 0 || claims.auth_time * 1000 > Date.now()) throw new Error(CLOSED);
      if (options.operatorStatusOnly && !allowsAdminStatus(claims)) throw new Error('operator_access_denied');
      return {issuer: claims.iss, subject: claims.sub, authenticatedAt: claims.auth_time * 1000};
    },
  };
}
