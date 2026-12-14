const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createRequire} = require('node:module');
const ts = require('typescript');
const vm = require('node:vm');

const now = Date.parse('2026-11-23T12:00:00Z');
const legacy = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const authority = 'Vote111111111111111111111111111111111111111';
const other = 'So11111111111111111111111111111111111111112';
const scope = {wallet: 'A1TMhSGzQxMr1TboBKtgixKz1sS6REASMxPo1qsyTSJd', cluster: 'devnet'};
function compile(path, require) {
  const exports = {};
  const source = readFileSync(path, 'utf8');
  const {outputText} = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  });
  vm.runInNewContext(outputText, {exports, require});
  return exports;
}

function load() {
  return compile(`${__dirname}/src/lib/solana-exposure-transition.ts`,
    () => ({LEGACY_TOKEN_PROGRAM: legacy})).advanceSolanaExposure;
}

function revision(sequence, changes = {}) {
  return {id: 'fixture-threat', sequence, cluster: 'devnet', policy: 'legacy-spl-delegate-v1',
    lifecycle: 'confirmed', severity: 'high', delegates: [authority], reviewedAt: now - 1000, validUntil: now + 600000, ...changes};
}
function snapshot(slot, changes = {}) {
  return {...scope, reportVersion: 'solana-manual-v1', commitment: 'finalized', generatedAt: new Date(now).toISOString(),
    coverage: [{program: legacy, slot, status: 'complete'}],
    delegates: [{account: other, mint: other, delegate: authority, delegatedRaw: '50', spendableRaw: '50'}], ...changes};
}

test('an exact incident wallet owner match survives missing, stale, conflicting and failed reads', () => {
  const advance = load();
  const {delegates, ...base} = revision(1);
  const rule = {...base, policy: 'wallet-owner-v1', account: scope.wallet, owner: authority};
  const read = (slot, owner = authority) => snapshot(slot, {
    coverage: [{program: legacy, status: 'unavailable', slot: null}],
    walletOwner: {status: 'observed', account: scope.wallet, owner, slot},
  });
  const match = advance(null, scope, rule, read(100), now);
  assert.equal(match.event?.kind, 'opened');
  assert.equal(match.state.matches?.[0]?.owner, authority);
  assert.equal(advance(match.state, scope, rule, read(100), now).event, null);
  for (const candidate of [null, read(100, other), read(99), {...read(101), generatedAt: new Date(now - 120001).toISOString()},
    {...read(101), walletOwner: {status: 'missing', account: scope.wallet, owner: null, slot: 101}}]) {
    const r = advance(match.state, scope, rule, candidate, now);
    assert.equal(r.state.status, 'unknown');
    assert.equal(r.state.lastKnown?.status, 'exposure_found');
    assert.equal(r.event, null);
  }
  const different = advance(null, scope, {...rule, account: other}, read(100), now);
  assert.equal(different.state.status, 'no_exposure_found');
  assert.equal(advance(match.state, scope, rule, read(101, other), now).event?.kind, 'resolved');
  const correction = advance(match.state, scope, {...rule, sequence: 2, account: other}, read(100), now);
  assert.equal(correction.event?.kind, 'corrected');
});

test('a newer verified revision correlates a persisted grant without a new slot', () => {
  const advance = load();
  const scan = snapshot(100);
  const first = advance(null, scope, revision(1, {delegates: [other]}), scan, now);
  assert.equal(first.state.status, 'no_exposure_found');
  assert.equal(first.event, null);
  const second = advance(first.state, scope, revision(2), scan, now);
  assert.equal(second.state.status, 'exposure_found');
  assert.equal(second.event.kind, 'opened');
  assert.equal(second.event.cause, 'registry_revision');
  assert.equal(second.state.matches[0].account, other);
  assert.equal(advance(second.state, scope, revision(2), scan, now).event, null);
});

test('partial, unavailable, stale and out-of-order evidence cannot resolve an open exposure', () => {
  const advance = load();
  const original = advance(null, scope, revision(1), snapshot(100), now).state;
  for (const scan of [null, snapshot(99, {delegates: []}), snapshot(100, {delegates: []}),
    snapshot(101, {generatedAt: new Date(now - 120001).toISOString(), delegates: []}),
    snapshot(101, {coverage: [{program: legacy, slot: 101, status: 'partial'}], delegates: []})]) {
    const result = advance(original, scope, revision(1), scan, now);
    assert.equal(result.state.status, 'unknown');
    assert.equal(result.state.lastKnown.status, 'exposure_found');
    assert.equal(result.event, null);
  }
  const resolved = advance(original, scope, revision(1), snapshot(101, {delegates: []}), now);
  assert.equal(resolved.event.kind, 'resolved');
  const reopened = advance(resolved.state, scope, revision(1), snapshot(102), now);
  assert.equal(reopened.event.kind, 'reopened');
});

test('revisions can worsen, improve, correct or retract a finding without claiming revocation', () => {
  const advance = load();
  const scan = snapshot(100);
  const original = advance(null, scope, revision(1), scan, now).state;
  const worse = advance(original, scope, revision(2, {severity: 'critical'}), scan, now);
  assert.equal(worse.event.kind, 'worsened');
  const easier = advance(worse.state, scope, revision(3, {severity: 'medium'}), scan, now);
  assert.equal(easier.event.kind, 'improved');
  const correction = advance(easier.state, scope, revision(4, {delegates: [other]}), scan, now);
  assert.equal(correction.event.kind, 'corrected');
  const retracted = advance(original, scope, revision(2, {lifecycle: 'retracted', delegates: []}), null, now);
  assert.equal(retracted.state.status, 'retracted');
  assert.equal(retracted.event.kind, 'retracted');
  assert.equal(retracted.state.lastKnown.status, 'exposure_found');
  assert.equal(advance(retracted.state, scope, revision(1), scan, now).state, retracted.state);
  assert.equal(advance(retracted.state, scope, revision(2, {lifecycle: 'retracted', delegates: []}), null, now).event, null);
  const pending = advance(retracted.state, scope, revision(3), null, now);
  const reactivated = advance(pending.state, scope, revision(3), scan, now);
  assert.equal(reactivated.event?.kind, 'reopened');
  assert.equal(advance(reactivated.state, scope, revision(3), scan, now).event, null);
});

test('unsupported, unreviewed or conflicting input fails closed and fences older projections', () => {
  const advance = load();
  const scan = snapshot(100);
  const original = advance(null, scope, revision(1), scan, now).state;
  const unknown = advance(original, scope, revision(2, {lifecycle: 'suspected'}), scan, now);
  assert.equal(unknown.state.status, 'unknown');
  assert.equal(unknown.state.sequence, 2);
  assert.equal(advance(unknown.state, scope, revision(1), scan, now).state, unknown.state);
  assert.equal(advance(original, scope, revision(1, {delegates: [other]}), scan, now).state.status, 'unknown');
  assert.equal(advance(null, scope, revision(1, {cluster: 'mainnet-beta'}), scan, now).state.status, 'unknown');
  assert.equal(advance(null, scope, revision(1, {validUntil: now}), scan, now).state.status, 'unknown');
  assert.equal(advance(null, scope, revision(1), null, now).state.status, 'unknown');
});

test('validated scanner reports replay a persisted grant, incomplete scan and scoped resolution', () => {
  const root = `${__dirname}/../../lib/api-zod`;
  const zodRequire = createRequire(`${root}/package.json`);
  const api = compile(`${root}/src/generated/api.ts`, zodRequire);
  const {parseArchivedSolanaReport} = compile(`${__dirname}/src/lib/solana-report.ts`,
    name => name === '@workspace/api-zod' ? api : zodRequire(name));
  function accepted(slot, grant, complete) {
    const report = snapshot(slot, {
      status: grant ? 'review' : 'partial', accountsChecked: grant ? 1 : 0,
      slotRange: {min: slot, max: slot + 1},
      coverage: [
        {program: legacy, slot, status: complete ? 'complete' : 'partial',
          reason: complete ? 'supported_scope_checked' : 'token_account_not_established', accountCount: grant || !complete ? 1 : 0},
        {program: token2022, slot: slot + 1, status: 'unsupported', reason: 'token2022_semantics_unsupported', accountCount: 1},
      ],
      limitations: ['Synthetic transition test.'],
    });
    report.delegates = grant ? [{...report.delegates[0], slot, program: legacy,
      balanceRaw: '50', state: 'initialized', reviewReason: 'ordinary_delegate_review'}] : [];
    const result = parseArchivedSolanaReport(report, now - 1000, now);
    assert.ok(result, 'fixture must be accepted by the actual report contract');
    return result;
  }
  const advance = load();
  const grant = accepted(100, true, true);
  const baseline = advance(null, scope, revision(1, {delegates: [other]}), grant, now);
  assert.equal(baseline.state.status, 'no_exposure_found');
  const opened = advance(baseline.state, scope, revision(2), grant, now + 1);
  const failed = advance(opened.state, scope, revision(2), accepted(101, false, false), now + 2);
  const resolved = advance(failed.state, scope, revision(2), accepted(102, false, true), now + 3);
  assert.equal(opened.event.kind, 'opened');
  assert.equal(failed.state.status, 'unknown');
  assert.equal(failed.state.lastKnown.status, 'exposure_found');
  assert.equal(resolved.event.kind, 'resolved');
  assert.equal(resolved.event.cause, 'snapshot');
});
