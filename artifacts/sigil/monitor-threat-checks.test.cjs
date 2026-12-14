const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

function load() {
  const exports = {};
  const source = readFileSync(`${__dirname}/src/lib/monitor-threat-checks.ts`, 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText,
    {exports, Map, Set, URLSearchParams});
  return exports;
}

const now = 1800000000000;
const scope = {wallet: 'HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ', cluster: 'mainnet-beta'};
const rule = {id: 'incident', sequence: 1, cluster: scope.cluster, policy: 'wallet-owner-v1', title: 'Known case',
  sources: ['https://example.com/case'], validUntil: now + 20000};
const makeReport = (fields = {}) => ({...scope, generatedAt: new Date(now - 110000).toISOString(), ...fields});
const makeProjection = (status, fields = {}) => ({...scope, threatId: rule.id, status, sequence: 1, policy: rule.policy, slot: 42, ...fields});

test('counts only bound results and makes earlier matches historical on expiry', () => {
  const {summarizeThreatCheck, threatCheckView} = load();
  const second = {...rule, id: 'another'};
  const snapshot = summarizeThreatCheck(scope, 'ready', [rule, second], new Map([
    [rule.id, makeProjection('exposure_found', {matches: [{account: scope.wallet, owner: 'owner'}]})],
    [second.id, makeProjection('no_exposure_found', {threatId: second.id, sequence: 2})],
  ]), makeReport(), now);
  assert.equal(snapshot.rules.length, 2);
  assert.equal(snapshot.rules[1].status, 'unknown');
  assert.equal(snapshot.expiresAt, now + 10000);
  assert.equal(threatCheckView(snapshot, now).status, 'partial');
  assert.equal(threatCheckView(snapshot, now).matches, 1);
  assert.equal(threatCheckView(snapshot, now + 10000).status, 'stale');
  assert.equal(threatCheckView(snapshot, now + 10000).matches, null);
});

test('empty, failed, missing and nonmatching reads stay distinct', () => {
  const {summarizeThreatCheck, threatCheckView} = load();
  const summarize = (status, rules, report) => threatCheckView(summarizeThreatCheck(scope, status, rules,
    new Map([[rule.id, makeProjection('no_exposure_found')]]), report, now), now);
  assert.equal(summarize('ready', [], null).status, 'unchecked');
  assert.equal(summarize('unavailable', [rule], makeReport()).status, 'unavailable');
  assert.equal(summarize('ready', [rule], null).status, 'partial');
  assert.equal(summarize('ready', [rule], makeReport({wallet: 'another'})).status, 'partial');
  assert.equal(summarize('ready', [rule], makeReport()).status, 'checked');
});

test('the in-memory journal is capped, scoped, and replaces rather than reuses current results after failure', () => {
  const {summarizeThreatCheck, recordThreatCheck, getThreatChecks} = load();
  const success = summarizeThreatCheck(scope, 'ready', [rule], new Map(), makeReport(), now);
  for (let i = 0; i < 21; i++) recordThreatCheck({...success, wallet: `wallet-${i}`});
  assert.equal(getThreatChecks(now).length, 20);
  assert.equal(getThreatChecks(now).some(check => check.wallet === 'wallet-0'), false);
  recordThreatCheck(success);
  recordThreatCheck(summarizeThreatCheck(scope, 'unavailable', [], new Map(), null, now + 10));
  assert.equal(getThreatChecks(now + 10).filter(check => check.wallet === scope.wallet).length, 1);
  assert.equal(getThreatChecks(now + 10)[0].status, 'unavailable');
  assert.equal(getThreatChecks(now + 10)[0].rules.length, 0);
  assert.equal(getThreatChecks(now + 3600010).length, 0);
});
