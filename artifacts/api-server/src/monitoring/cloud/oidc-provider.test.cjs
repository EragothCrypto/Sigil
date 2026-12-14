const {test} = require('node:test');
const assert = require('node:assert/strict');
const {generateKeyPairSync, sign} = require('node:crypto');
const {buildSync} = require('esbuild');
const vm = require('node:vm');

function load() {
  const {outputFiles: [bundle]} = buildSync({stdin: {resolveDir: __dirname,
    contents: ['oidc-provider', 'oidc-flow', 'oidc-router', 'session'].map(file => `export * from './${file}.ts'`).join(';\n')}, bundle: true,
    platform: 'node', format: 'cjs', packages: 'external', write: false});
  const module = {exports: {}};
  vm.compileFunction(bundle.text, ['module', 'exports', 'require'])(module, module.exports, require);
  return module.exports;
}

test('staging OIDC requires a signed issuer identity, S256, matching state and nonce, and fresh authentication', async () => {
  const {createStagingOidcProvider, createOidcFlow, createStagingOidcRouter, createCloudSessions,
    CLOUD_SESSION_COOKIE, OIDC_ATTEMPT_COOKIE} = load();
  const issuer = 'https://issuer.example.test/realms/sigil';
  const redirectUri = 'https://sigil.example.test/cloud/auth/callback';
  const clientId = 'sigil-staging';
  const pair = generateKeyPairSync('rsa', {modulusLength: 2048});
  const jwk = {...pair.publicKey.export({format: 'jwk'}), kid: 'staging-key', alg: 'RS256', use: 'sig'};
  const metadata = {issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/keys`, code_challenge_methods_supported: ['S256'], id_token_signing_alg_values_supported: ['RS256'],
    response_types_supported: ['code'], subject_types_supported: ['public'], token_endpoint_auth_methods_supported: ['client_secret_basic']};
  let challenge;
  let claimMutation = {};
  let corrupt = false;
  let tokenCalls = 0;
  const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
  const fakeTransport = async (resource, options) => {
    const url = new URL(resource);
    assert.equal(url.origin, new URL(issuer).origin);
    if (url.pathname.includes('/.well-known/')) return Response.json(metadata);
    if (url.href === metadata.jwks_uri) return Response.json({keys: [jwk]});
    assert.equal(url.href, metadata.token_endpoint);
    tokenCalls++;
    assert.equal(new URLSearchParams(options.body).get('code_verifier'), challenge.verifier);
    assert.match(new Headers(options.headers).get('authorization'), /^Basic /);
    const now = Math.floor(Date.now() / 1000);
    const claims = {iss: issuer, aud: clientId, sub: 'synthetic-subject', iat: now, exp: now + 60, auth_time: now,
      nonce: challenge.nonce, ...claimMutation};
    const message = `${encode({alg: 'RS256', kid: jwk.kid})}.${encode(claims)}`;
    const signature = sign('RSA-SHA256', Buffer.from(corrupt ? message + 'x' : message), pair.privateKey).toString('base64url');
    return Response.json({access_token: 'synthetic-test-token', token_type: 'Bearer', id_token: `${message}.${signature}`});
  };
  const provider = await createStagingOidcProvider({issuer, redirectUri, clientId, clientSecret: 'synthetic-secret'}, fakeTransport);
  challenge = await provider.begin();
  const auth = new URL(challenge.authorizationUrl);
  assert.equal(auth.origin, new URL(issuer).origin);
  assert.equal(auth.searchParams.get('redirect_uri'), redirectUri);
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(auth.searchParams.get('scope'), 'openid');
  assert.equal(auth.searchParams.get('max_age'), '0');
  const callback = (state = challenge.state) => new URLSearchParams({state, code: 'synthetic-code'}).toString();
  const verified = await provider.verify(callback(), challenge);
  assert.equal(verified.subject, 'synthetic-subject');
  assert.equal(verified.issuer, issuer);
  assert.ok(Math.abs(verified.authenticatedAt - Date.now()) < 2000);
  const before = tokenCalls;
  await assert.rejects(() => provider.verify(callback('other-state'), challenge));
  assert.equal(tokenCalls, before);
  await assert.rejects(() => provider.verify(callback() + '&state=duplicate', challenge));
  for (const claims of [{nonce: 'different'}, {aud: 'different'}, {iss: 'https://different.test'},
    {auth_time: Math.floor(Date.now() / 1000) - 900}]) {
    claimMutation = claims;
    await assert.rejects(() => provider.verify(callback(), challenge));
  }
  claimMutation = {};
  corrupt = true;
  await assert.rejects(() => provider.verify(callback(), challenge));

  // In-process issuer transport; actual HTTP endpoints, OIDC client and signed token validation.
  corrupt = false;
  const attempts = new Map();
  const records = new Map();
  const subject = 'aaaaaaaa-0000-4000-8000-000000000001';
  const sessions = createCloudSessions({
    save: async (key, value) => records.set(key, value), find: async key => records.get(key) ?? null,
    revoke: async key => records.delete(key),
  });
  const flow = createOidcFlow({provider: {...provider, begin: async () => {
    challenge = await provider.begin();
    return challenge;
  }}, sessions, repository: {
    save: async (key, value) => attempts.set(key, value),
    consume: async (key, state, now) => {
      const attempt = attempts.get(key);
      if (attempt?.state !== state || attempt.expiresAt <= now) return null;
      attempts.delete(key);
      return attempt;
    },
    accountFor: async identity => {assert.equal(identity.subject, 'synthetic-subject'); return subject;},
  }});
  const express = require('express');
  const app = express();
  app.use(createStagingOidcRouter('https://sigil.example.test', flow));
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/cloud/auth`;
    const request = (path, init) => fetch(base + path, {redirect: 'manual', signal: AbortSignal.timeout(5000), ...init});
    assert.equal((await request('/login', {method: 'POST', headers: {Origin: 'https://different.test'}})).status, 403);
    assert.equal(attempts.size, 0);
    const redirect = await request('/login', {method: 'POST', headers: {Origin: 'https://sigil.example.test'}});
    assert.equal(redirect.status, 303);
    assert.match(redirect.headers.get('cache-control'), /no-store/);
    const attemptHeader = redirect.headers.getSetCookie()[0];
    assert.ok(attemptHeader.startsWith(OIDC_ATTEMPT_COOKIE + '='));
    assert.match(attemptHeader, /Secure; HttpOnly; SameSite=Lax/);
    const cookie = attemptHeader.split(';')[0];
    assert.equal((await request('/callback?' + callback())).status, 401);
    const accepted = await request('/callback?' + callback(), {headers: {Cookie: cookie}});
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.get('location'), '/settings/cloud');
    const newCookie = accepted.headers.getSetCookie().find(value => value.startsWith(CLOUD_SESSION_COOKIE + '='));
    const token = newCookie.split(';')[0].slice(CLOUD_SESSION_COOKIE.length + 1);
    assert.equal((await sessions.resolve(token)).accountId, subject);
    assert.equal((await request('/callback?' + callback(), {headers: {Cookie: cookie}})).status, 401);
    assert.equal(records.size, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
