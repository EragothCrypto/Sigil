const {test} = require('node:test');
const assert = require('node:assert/strict');
const {existsSync, readFileSync} = require('node:fs');
const {createRequire} = require('node:module');
const ts = require('typescript');
const vm = require('node:vm');
const zodRequire = createRequire(`${__dirname}/../../lib/api-zod/package.json`);
function compile(file, require) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(file, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText, {exports, require, Date, Set, BigInt});
  return exports;
}
function load() {
  const file = `${__dirname}/src/lib/solana-report.ts`; assert.ok(existsSync(file), 'client report validator must exist');
  const api = compile(`${__dirname}/../../lib/api-zod/src/generated/api.ts`, zodRequire);
  return compile(file, name => name === '@workspace/api-zod' ? api : zodRequire(name));
}
test('archive validation allows bounded old evidence without weakening live acceptance', () => {
  const {parseSolanaReport, parseArchivedSolanaReport} = load();
  const old = fixture();
  const now = Date.now();
  old.generatedAt = new Date(now - 3600000).toISOString();
  assert.equal(parseSolanaReport(old, wallet, 'devnet'), null);
  assert.ok(parseArchivedSolanaReport(old, now - 7200000, now));
  assert.equal(parseArchivedSolanaReport(old, now - 1800000, now), null);
  old.coverage[0].accountCount = 1;
  assert.equal(parseArchivedSolanaReport(old, now - 7200000, now), null);
});
const wallet = '11111111111111111111111111111111';
const legacy = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
test('close authority evidence requires a complete inventory of decoded rows and consistent mint identity', () => {
  const parse = load().parseSolanaReport;
  const r = fixture();
  r.accountsChecked = 1;
  r.coverage[0].accountCount = 1;
  const account = {account: wallet, mint: 'So11111111111111111111111111111111111111112', authority: null};
  r.closeAuthorities = {version: 'legacy-close-v1', accounts: [account]};
  assert.ok(parse(r, wallet, 'devnet'));
  assert.equal(parse({...r, closeAuthorities: {...r.closeAuthorities, accounts: []}}, wallet, 'devnet'), null);
  const review = {...r, status: 'review', delegates: [{
    account: wallet, mint: wallet, program: legacy, delegate: wallet, balanceRaw: '1', delegatedRaw: '1',
    spendableRaw: '1', state: 'initialized', slot: 100, reviewReason: 'ordinary_delegate_review',
  }]};
  assert.equal(parse(review, wallet, 'devnet'), null);
  assert.ok(parse({...r, closeAuthorities: undefined}, wallet, 'devnet'));
});
test('mint authority evidence is scoped to the legacy inventory and a nondecreasing finalized slot', () => {
  const parse = load().parseSolanaReport;
  const r = fixture();
  r.accountsChecked = 1;
  r.coverage[0].accountCount = 1;
  const mint = 'So11111111111111111111111111111111111111112';
  r.closeAuthorities = {version: 'legacy-close-v1', accounts: [{account: wallet, mint, authority: null}]};
  const evidence = {version: 'legacy-mint-v1', status: 'complete', slot: 103, mints: [{mint, mintAuthority: null, freezeAuthority: wallet}]};
  assert.ok(parse({...r, mintAuthorities: evidence}, wallet, 'devnet'));
  for (const update of [{slot: 99}, {mints: []}, {mints: [{...evidence.mints[0], mint: wallet}]}, {status: 'unavailable'}]) {
    assert.equal(parse({...r, mintAuthorities: {...evidence, ...update}}, wallet, 'devnet'), null);
  }
  assert.ok(parse({...r, mintAuthorities: {...evidence, status: 'partial', mints: []}}, wallet, 'devnet'));
});
function fixture() {return {reportVersion: 'solana-manual-v1', wallet, cluster: 'devnet', generatedAt: new Date().toISOString(), status: 'no_delegates_found', commitment: 'finalized', slotRange: {min: 100, max: 101}, coverage: [{program: legacy, status: 'complete', reason: 'supported_scope_checked', slot: 100, accountCount: 0}, {program: token2022, status: 'complete', reason: 'no_token2022_accounts_returned', slot: 101, accountCount: 0}], accountsChecked: 0, delegates: [], limitations: ['Read-only scope.']};}
test('wallet owner evidence must bind to the scanned address and distinguish missing, observed and unavailable', () => {
  const parse = load().parseSolanaReport;
  const r = fixture();
  const observed = {status: 'observed', account: wallet, owner: legacy, slot: 102};
  assert.equal(parse({...r, walletOwner: observed}, wallet, 'devnet').walletOwner.owner, legacy);
  assert.ok(parse({...r, walletOwner: {...observed, status: 'missing', owner: null}}, wallet, 'devnet'));
  assert.ok(parse({...r, walletOwner: {...observed, status: 'unavailable', owner: null, slot: null}}, wallet, 'devnet'));
  for (const change of [{account: legacy}, {owner: null}, {slot: null}, {status: 'missing'}, {status: 'unavailable'}]) {
    assert.equal(parse({...r, walletOwner: {...observed, ...change}}, wallet, 'devnet'), null);
  }
});
test('Token-2022 evidence binds to inventory, slots and extension configuration without changing legacy verdict', () => {
  const parse = load().parseSolanaReport;
  const r = fixture();
  r.status = 'partial';
  Object.assign(r.coverage[1], {status: 'unsupported', accountCount: 1});
  const mint = 'So11111111111111111111111111111111111111112';
  const row = {mint, mintAuthority: null, freezeAuthority: null, mintCloseAuthority: null, permanentDelegate: wallet,
    transferHookAuthority: null, transferHookProgram: null, extensions: ['PermanentDelegate']};
  const account = {account: wallet, mint, closeAuthority: null, state: 'initialized', extensions: []};
  const evidence = {version: 'token2022-authority-v1', status: 'complete', accountSlot: 101, mintSlot: 102, accounts: [account], mints: [row]};
  assert.equal(parse({...r, token2022Authorities: evidence}, wallet, 'devnet')?.token2022Authorities?.mints[0].permanentDelegate, wallet);
  for (const update of [{accountSlot: 100}, {mintSlot: 100}, {mints: []}, {mints: [{...row, mint: wallet}]},
    {mints: [{...row, extensions: []}]}, {accounts: [account, account]}, {status: 'unavailable'}]) {
    assert.equal(parse({...r, token2022Authorities: {...evidence, ...update}}, wallet, 'devnet'), null);
  }
  assert.ok(parse({...r, token2022Authorities: {...evidence, status: 'partial', mintSlot: null, mints: []}}, wallet, 'devnet'));
});
test('generated response validation binds wallet/cluster and rejects malformed or contradictory successful JSON', () => {
  const parse = load().parseSolanaReport;
  assert.ok(parse(fixture(), wallet, 'devnet'));
  assert.equal(parse(fixture(), wallet, 'mainnet-beta'), null);
  assert.equal(parse(fixture(), 'So11111111111111111111111111111111111111112', 'devnet'), null);
  for (const change of [r => delete r.coverage, r => r.coverage[0].slot = -1, r => r.coverage[1].program = legacy, r => r.coverage[0].status = 'unavailable', r => r.slotRange.min = 102, r => r.accountsChecked = 1, r => r.generatedAt = 'invalid', r => r.generatedAt = '2020-01-01T00:00:00.000Z']) {
    const value = fixture(); change(value); assert.equal(parse(value, wallet, 'devnet'), null);
  }
});
test('partial and unavailable are accepted only with consistent coverage; delegates cannot forge spendable units', () => {
  const parse = load().parseSolanaReport;
  const partial = fixture(); partial.status = 'partial'; partial.coverage[1].status = 'unsupported'; partial.coverage[1].accountCount = 1;
  assert.ok(parse(partial, wallet, 'devnet'));
  const unavailable = fixture(); unavailable.status = 'unavailable'; unavailable.slotRange = null; unavailable.coverage.forEach(c => {c.status = 'unavailable'; c.slot = null; c.accountCount = null;});
  assert.ok(parse(unavailable, wallet, 'devnet'));
  const review = fixture(); review.status = 'review'; review.accountsChecked = 1; review.coverage[0].accountCount = 1;
  review.delegates.push({account: wallet, mint: 'So11111111111111111111111111111111111111112', program: legacy, delegate: 'Vote111111111111111111111111111111111111111', balanceRaw: '500', delegatedRaw: '250', spendableRaw: '250', state: 'initialized', slot: 100, reviewReason: 'ordinary_delegate_review'});
  assert.ok(parse(review, wallet, 'devnet'));
  review.delegates[0].spendableRaw = '500'; assert.equal(parse(review, wallet, 'devnet'), null);
});
