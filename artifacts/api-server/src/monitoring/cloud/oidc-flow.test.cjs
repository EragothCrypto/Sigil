const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');
const vm = require('node:vm');

function load() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/oidc-flow.ts`], bundle: true,
    platform: 'node', format: 'cjs', packages: 'external', write: false});
  const module = {exports: {}};
  vm.compileFunction(bundle.text, ['module', 'exports', 'require'])(module, module.exports, require);
  return module.exports;
}

test('the browser-bound callback uses its challenge once before it can resolve an account or issue a session', async () => {
  const {createOidcFlow} = load();
  const map = new Map();
  const check = {state: 's'.repeat(43), nonce: 'n'.repeat(43), verifier: 'v'.repeat(43), authorizationUrl: 'https://issuer.test/start'};
  let time = 1800000000000;
  const account = 'aaaaaaaa-0000-4000-8000-000000000001';
  let verifies = 0;
  let issued = 0;
  const flow = createOidcFlow({
    provider: {redirectUri: 'https://sigil.test/cloud/auth/callback', begin: async () => check,
      verify: async (query, values) => {
        verifies++;
        assert.equal(values.verifier, check.verifier);
        assert.equal(new URLSearchParams(query).get('state'), check.state);
        return {issuer: 'https://issuer.test', subject: 'synthetic', authenticatedAt: time};
      }},
    repository: {
      save: async (digest, value) => map.set(digest, value),
      consume: async (digest, state, now) => {
        const value = map.get(digest);
        if (value?.state !== state || value.expiresAt <= now) return null;
        map.delete(digest);
        return value;
      },
      accountFor: async identity => {assert.equal(identity.subject, 'synthetic'); return account;},
    },
    sessions: {resolve: async () => null, revoke: async () => {}, issue: async id => {
      assert.equal(id, account); issued++; return {token: 't'.repeat(43), expiresAt: time + 1000};
    }},
    now: () => time,
  });
  const started = await flow.start();
  assert.equal(started.authorizationUrl, check.authorizationUrl);
  const callback = `code=test&state=${check.state}`;
  await assert.rejects(() => flow.finish(callback, 'x'.repeat(43), null));
  await assert.rejects(() => flow.finish('code=test&state=' + 'x'.repeat(43), started.browserToken, null));
  assert.equal(verifies, 0);
  const concurrent = await Promise.allSettled([
    flow.finish(callback, started.browserToken, null), flow.finish(callback, started.browserToken, null),
  ]);
  assert.equal(concurrent.filter(value => value.status === 'fulfilled').length, 1);
  assert.equal(verifies, 1);
  assert.equal(issued, 1);
  const expired = await flow.start();
  time += 300000;
  await assert.rejects(() => flow.finish(callback, expired.browserToken, null));
  assert.equal(issued, 1);
});
