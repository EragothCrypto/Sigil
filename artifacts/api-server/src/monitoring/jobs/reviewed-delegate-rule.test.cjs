const assert = require('node:assert/strict');
const {createHash, generateKeyPairSync, sign} = require('node:crypto');
const {test} = require('node:test');
const {buildSync} = require('esbuild');

test('offline rule review rejects unsigned, mismatched, stale and nondelegate records', () => {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/reviewed-delegate-rule.ts`],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false});
  const fixture = {exports: {}};
  new Function('module', 'exports', 'require', bundle.text)(fixture, fixture.exports, require);
  const {verifyReviewedDelegateRule: verify} = fixture.exports;
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  const trust = new Map([['fixture-reviewer', publicKey]]);
  const now = Date.parse('2026-11-26T14:00:00.000Z');
  const payload = {schema: 'sigil-reviewed-delegate-v1', cluster: 'mainnet-beta', id: 'synthetic-review', sequence: '1',
    state: 'confirmed', delegates: ['So11111111111111111111111111111111111111112'], reviewedAt: new Date(now).toISOString(),
    primarySource: 'https://review.example.test/source', transactions: ['1'.repeat(64)]};
  const signed = data => {
    const payload = Buffer.from(JSON.stringify(data));
    return {keyId: 'fixture-reviewer', payload, signature: sign(null, payload, privateKey)};
  };
  const original = signed(payload);
  const admission = verify(original, trust, now);
  assert.equal(admission.review.digest, createHash('sha256').update(original.payload).digest('hex'));
  assert.deepEqual(admission.revision.delegates, payload.delegates);
  const retracted = verify(signed({...payload, sequence: '2', state: 'retracted', delegates: []}), trust, now);
  assert.equal(retracted.revision.state, 'retracted');
  assert.deepEqual(retracted.revision.delegates, []);
  for (const extra of [{schema: 'wallet-owner-v1'}, {cluster: 'devnet'}, {delegates: []},
    {delegates: [...payload.delegates, ...payload.delegates]}, {state: 'retracted'}, {transactions: ['1'.repeat(63)]},
    {primarySource: 'https://user:password@review.example.test/'}, {primarySource: 'https://review.example.test/?token=secret'},
    {reviewedAt: new Date(now + 1).toISOString()}, {reviewedAt: '2026-10-25T14:00:00.000Z'}]) {
    assert.throws(() => verify(signed({...payload, ...extra}), trust, now), /invalid_delegate_review/);
  }
  assert.throws(() => verify(original, new Map(), now), /delegate_review_signature_refused/);
  assert.throws(() => verify({...original, payload: signed({...payload, sequence: '2'}).payload}, trust, now), /delegate_review_signature_refused/);
});
