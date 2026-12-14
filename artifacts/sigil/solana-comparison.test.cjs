const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

const legacy = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
function load(name = 'compareSolanaScan') {
  const exports = {};
  const source = readFileSync(`${__dirname}/src/lib/solana-comparison.ts`, 'utf8');
  const {outputText} = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  });
  vm.runInNewContext(outputText, {exports, require: () => ({LEGACY_TOKEN_PROGRAM: legacy})});
  return exports[name];
}

test('Token-2022 configuration diffs preserve prior complete evidence across partial and stale reads', () => {
  const compare = load('compareToken2022Scan');
  const scan = (slot, delegate) => ({...report(slot, [], 'unavailable'), token2022Authorities: {
    version: 'token2022-authority-v1', status: 'complete', accountSlot: slot, mintSlot: slot + 3,
    accounts: [{account: 'account-a', mint: 'mint-a', closeAuthority: null, state: 'initialized', extensions: []}],
    mints: [{mint: 'mint-a', permanentDelegate: delegate, mintAuthority: null, freezeAuthority: null,
      mintCloseAuthority: null, transferHookAuthority: null, transferHookProgram: null, extensions: ['PermanentDelegate']}],
  }});
  const before = scan(100, 'delegate-a');
  assert.equal(compare(null, before).status, 'baseline');
  const partial = scan(101, null);
  partial.token2022Authorities.status = 'partial';
  assert.equal(compare(before, partial).baseline, before);
  const stale = scan(102, null);
  stale.token2022Authorities.mintSlot = 103;
  assert.equal(compare(before, stale).status, 'unavailable');
  assert.equal(compare(before, {...scan(104, null), wallet: 'wallet-b'}).status, 'unavailable');
  const next = compare(before, scan(104, null));
  assert.equal(next.status, 'compared');
  assert.equal(next.changes.length, 1);
  assert.equal(next.changes[0].role, 'Permanent delegate');
  assert.equal(next.changes[0].after, null);
  const empty = scan(105, null);
  Object.assign(empty.token2022Authorities, {mintSlot: null, accounts: [], mints: []});
  const absent = compare(before, empty);
  assert.equal(absent.status, 'compared');
  assert.equal(absent.changes.length, 0);
  assert.equal(absent.unmatched, 2);
});

function delegate(account, delegatedRaw = '250', authority = 'authority-a') {
  return {account, mint: 'mint-a', delegate: authority, delegatedRaw, balanceRaw: '500'};
}

function report(slot, delegates, coverage = 'complete') {
  return {
    wallet: 'wallet-a', cluster: 'devnet', reportVersion: 'solana-manual-v1', commitment: 'finalized',
    coverage: [{program: legacy, status: coverage, slot}, {program: 'token-2022', status: 'unsupported', slot: slot + 2}],
    delegates,
  };
}

test('first scan establishes a baseline and a newer complete legacy scan classifies exact changes', () => {
  const compare = load();
  const before = report(100, [delegate('d'), delegate('b'), delegate('c')]);
  const initial = compare(null, before);
  assert.equal(initial.status, 'baseline');
  assert.equal(initial.baseline, before);
  const after = report(101, [delegate('c', '250', 'authority-b'), delegate('a'), delegate('b', '18446744073709551615')]);
  const next = compare(initial.baseline, after);
  assert.equal(next.status, 'compared');
  assert.equal(next.baseline, after);
  assert.equal(next.beforeSlot, 100);
  assert.equal(next.afterSlot, 101);
  assert.equal(Array.from(next.changes, c => `${c.account}:${c.kind}`).join(','), 'a:added,b:allowance_changed,c:replaced,d:no_longer_observed');
  assert.equal(next.changes[1].after.delegatedRaw, '18446744073709551615');
});

test('a balance-only change advances the baseline with zero permission changes', () => {
  const compare = load();
  const before = report(100, [delegate('a')]);
  const after = report(101, [{...delegate('a'), balanceRaw: '100'}]);
  const next = compare(before, after);
  assert.equal(next.status, 'compared');
  assert.equal(next.changes.length, 0);
  assert.equal(next.baseline, after);
});

test('freeze and thaw preserve delegate identity while changing its usable state', () => {
  const compare = load();
  const initialized = {...delegate('a'), state: 'initialized', spendableRaw: '250'};
  const frozen = {...initialized, state: 'frozen', spendableRaw: '0'};
  const before = report(100, [initialized]);
  const freeze = compare(before, report(101, [frozen]));
  assert.equal(freeze.changes[0].kind, 'account_state_changed');
  assert.equal(freeze.changes[0].after.state, 'frozen');
  assert.equal(freeze.changes[0].after.delegatedRaw, '250');
  const thaw = compare(freeze.baseline, report(102, [{...initialized, delegatedRaw: '100', spendableRaw: '100'}]));
  assert.equal(thaw.changes[0].kind, 'allowance_changed');
  assert.equal(thaw.changes[0].before.state, 'frozen');
  assert.equal(thaw.changes[0].after.state, 'initialized');
});

test('close authority comparison distinguishes explicit changes, missing accounts, and older reports', () => {
  const compare = load();
  const tracked = (slot, accounts) => ({...report(slot, []), closeAuthorities: {version: 'legacy-close-v1', accounts}});
  const row = (account, authority, mint = 'mint') => ({account, authority, mint});
  const before = tracked(100, [row('a', 'third-party'), row('b', 'third-party'), row('c', null), row('d', 'third-party')]);
  const next = tracked(101, [row('a', null), row('c', 'new'), row('d', null, 'new-mint')]);
  const result = compare(before, next);
  assert.equal(result.closeAuthorityDiff.unmatched, 2);
  assert.equal(Array.from(result.closeAuthorityDiff.changes, c => `${c.account}:${c.before}:${c.after}`).join(','), 'a:third-party:null,c:null:new');
  assert.equal(compare(report(100, []), next).closeAuthorityDiff, null);
  assert.equal(compare(before, {...next, coverage: report(101, [], 'partial').coverage}).status, 'unavailable');
});

test('mint authority comparison uses its own ordered slots through a partial read', () => {
  const compare = load();
  const mintReport = (slot, mintSlot, freezeAuthority, status = 'complete') => ({...report(slot, []),
    mintAuthorities: {version: 'legacy-mint-v1', status, slot: mintSlot, mints: [{mint: 'mint', mintAuthority: null, freezeAuthority}]}});
  const before = mintReport(100, 105, 'old');
  const partial = compare(before, mintReport(101, 106, null, 'partial'));
  assert.equal(partial.mintAuthorityDiff, null);
  assert.equal(partial.mintBaseline, before.mintAuthorities);
  const equal = compare(partial.baseline, mintReport(102, 105, null), partial.mintBaseline);
  assert.equal(equal.mintAuthorityDiff, null);
  assert.equal(equal.mintBaseline, before.mintAuthorities);
  const after = compare(equal.baseline, mintReport(103, 107, null), equal.mintBaseline);
  assert.equal(after.mintAuthorityDiff.beforeSlot, 105);
  assert.equal(after.mintAuthorityDiff.afterSlot, 107);
  assert.equal(after.mintAuthorityDiff.changes[0].role, 'freezeAuthority');
  assert.equal(after.mintAuthorityDiff.changes[0].after, null);
});

test('failed and incomplete rescans preserve the last comparable baseline', () => {
  const compare = load();
  const before = report(100, [delegate('a')]);
  for (const after of [null, report(101, [], 'partial'), report(null, [], 'unavailable')]) {
    const next = compare(before, after);
    assert.equal(next.status, 'unavailable');
    assert.equal(next.baseline, before);
    assert.equal(next.changes, undefined);
  }
  assert.equal(compare(null, report(100, [], 'partial')).baseline, null);
  assert.equal(compare(before, report(102, [])).changes[0].kind, 'no_longer_observed');
});

test('incompatible scope, mint or finalized ordering cannot advance the baseline', () => {
  const compare = load();
  const before = report(100, [delegate('a')]);
  for (const [after, reason] of [
    [report(100, []), 'slot_not_newer'],
    [report(99, []), 'slot_not_newer'],
    [{...report(101, []), wallet: 'wallet-b'}, 'scope_mismatch'],
    [{...report(101, []), cluster: 'mainnet-beta'}, 'scope_mismatch'],
    [{...report(101, []), reportVersion: 'future'}, 'scope_mismatch'],
    [{...report(101, []), commitment: 'confirmed'}, 'scope_mismatch'],
    [report(101, [{...delegate('a'), mint: 'mint-b'}]), 'mint_mismatch'],
  ]) {
    const next = compare(before, after);
    assert.equal(next.status, 'unavailable');
    assert.equal(next.reason, reason);
    assert.equal(next.baseline, before);
  }
});
