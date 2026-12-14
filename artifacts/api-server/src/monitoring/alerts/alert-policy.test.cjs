const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');

function loadPolicy() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/alert-policy.ts`],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false});
  const module = {exports: {}};
  new Function('module', 'exports', 'require', bundle.text)(module, module.exports, require);
  return module.exports.decidePrivateAlert;
}

const transition = {watchId: 'aaaaaaaa-0000-4000-8000-000000000001', cluster: 'devnet', ruleId: 'synthetic-rule', version: '3',
  kind: 'opened', status: 'matched', superseded: false};
const context = {watchAuthorized: true, inboxOptIn: true, revisionCurrent: true, comparableFresh: true, previouslyShown: false};

test('private alerts require consent, the current rule, and fresh comparable evidence', () => {
  const decide = loadPolicy();
  const result = decide(transition, context);
  assert.deepEqual(result, {action: 'record', key: 'aaaaaaaa-0000-4000-8000-000000000001:devnet:synthetic-rule:3', kind: 'match_observed'});
  for (const changes of [{watchAuthorized: false}, {inboxOptIn: false}, {revisionCurrent: false}, {comparableFresh: false}]) {
    assert.equal(decide(transition, {...context, ...changes}).action, 'skip');
  }
  assert.equal(decide({...transition, superseded: true}, context).action, 'skip');
  assert.equal(decide({...transition, status: 'not_observed'}, context).action, 'skip');
  assert.equal(decide({...transition, ruleId: '<script>'}, context).action, 'skip');
  assert.equal(decide({...transition, version: '9223372036854775808'}, context).action, 'skip');
  assert.deepEqual(decide(transition, context), result, 'replay uses the same storage uniqueness key');
});

test('follow-ups do not invent escalations, revocations or a first-time retraction alert', () => {
  const decide = loadPolicy();
  const prior = {...context, previouslyShown: true};
  for (const [kind, status, expected] of [
    ['changed', 'matched', 'match_changed'], ['no_longer_observed', 'not_observed', 'match_no_longer_observed'],
    ['corrected', 'not_observed', 'attribution_corrected'], ['retracted', 'retracted', 'rule_retracted'],
  ]) {
    const event = {...transition, kind, status};
    assert.equal(decide(event, prior).kind, expected);
    assert.equal(decide(event, context).action, 'skip');
  }
  assert.equal(decide({...transition, kind: 'no_longer_observed', status: 'not_observed'}, {...prior, comparableFresh: false}).action, 'skip');
  assert.equal(decide({...transition, kind: 'retracted', status: 'retracted'}, {...prior, comparableFresh: false}).kind, 'rule_retracted');
});
