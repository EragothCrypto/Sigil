const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

function load(fetch) {
  const exports = {};
  const source = readFileSync(`${__dirname}/src/lib/solana-threat-registry.ts`, 'utf8');
  const {outputText} = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  });
  vm.runInNewContext(outputText, {exports, require, URL, fetch, TextDecoder});
  return exports;
}

function fixture() {
  return {id: 'fixture', sequence: 1, cluster: 'devnet', policy: 'legacy-spl-delegate-v1',
    lifecycle: 'confirmed', severity: 'high', delegates: ['Vote111111111111111111111111111111111111111'],
    reviewedAt: 1, validUntil: 2, title: 'Synthetic fixture', reviewer: 'Test reviewer',
    sources: ['https://example.com/evidence']};
}

test('the shipped registry contains the sourced Mainnet owner rule and no devnet incident', () => {
  const {parseSolanaThreatRegistry} = load();
  const file = readFileSync(`${__dirname}/public/solana-threat-registry-v1.json`, 'utf8');
  const revisions = parseSolanaThreatRegistry(file);
  assert.equal(revisions.length, 1);
  const [incident] = revisions;
  assert.equal(incident.cluster, 'mainnet-beta');
  assert.equal(incident.policy, 'wallet-owner-v1');
  assert.equal(incident.account, '9w2e3kpt5XUQXLdGb51nRWZoh4JFs6FL7TdEYsvKq6Wb');
  assert.equal(incident.owner, 'GKJBELftW5Rjg24wP88NRaKGsEBtrPLgMiv3DhbJwbzQ');
  assert.equal(new URL(incident.sources[0]).hostname, 'slowmist.medium.com');
  for (const update of [{delegates: [incident.owner]}, {account: ''}, {owner: ''}, {incidentAt: incident.reviewedAt + 1}]) {
    assert.equal(parseSolanaThreatRegistry(JSON.stringify({version: 1, revisions: [{...incident, ...update}]})), null);
  }
});

test('validated revisions require a unique scoped identity and safe provenance', () => {
  const {parseSolanaThreatRegistry} = load();
  const parse = (...revisions) => parseSolanaThreatRegistry(JSON.stringify({version: 1, revisions}));
  assert.equal(parse(fixture())[0].id, 'fixture');
  assert.equal(parse(fixture(), fixture()), null);
  assert.equal(parse(fixture(), {...fixture(), cluster: 'mainnet-beta'}).length, 2);
  for (const update of [
    {sources: ['javascript:alert(1)']}, {sources: ['https://user@example.com/source']}, {sources: []},
    {delegates: []}, {reviewer: ''}, {validUntil: 1}, {sequence: 0}, {policy: 'untrusted'},
  ]) assert.equal(parse({...fixture(), ...update}), null);
});

test('registry retrieval omits credentials, rejects redirects and bounds the received bytes', async () => {
  const signal = new AbortController().signal;
  const url = 'https://sigil.example/solana-threat-registry-v1.json';
  let response = new Response(JSON.stringify({version: 1, revisions: []}));
  const {fetchSolanaThreatRegistry, MAX_REGISTRY_BYTES} = load(async (target, options) => {
    assert.equal(target, url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal, signal);
    return response;
  });
  assert.equal((await fetchSolanaThreatRegistry(url, signal)).length, 0);
  response = new Response(' '.repeat(MAX_REGISTRY_BYTES + 1));
  await assert.rejects(fetchSolanaThreatRegistry(url, signal), /exceeds limits/);
  response = new Response('{}', {status: 503});
  await assert.rejects(fetchSolanaThreatRegistry(url, signal), /Registry unavailable/);
});
