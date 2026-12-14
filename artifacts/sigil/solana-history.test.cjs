const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {webcrypto} = require('node:crypto');
const ts = require('typescript');
const vm = require('node:vm');

const legacy = 'legacy';
const now = Date.now();
function report(slot, wallet = 'wallet', delegatedRaw = '50') {
  return {
    reportVersion: 'solana-manual-v1', wallet, cluster: 'devnet', commitment: 'finalized',
    generatedAt: new Date(now).toISOString(),
    coverage: [{program: legacy, status: 'complete', slot}],
    delegates: [{account: 'account', mint: 'mint', delegate: 'delegate', delegatedRaw, slot, state: 'initialized'}],
  };
}
const exportsObject = {};
const requireStub = () => ({
  LEGACY_TOKEN_PROGRAM: legacy,
  parseArchivedSolanaReport: (r, since, until) => r?.coverage &&
    Date.parse(r.generatedAt) >= since && Date.parse(r.generatedAt) <= until ? r : null,
});
const source = () => ts.transpileModule(readFileSync(`${__dirname}/src/lib/solana-history.ts`, 'utf8'), {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
}).outputText;
function load() {
  vm.runInNewContext(source(), {exports: exportsObject, require: requireStub, crypto: webcrypto, TextEncoder});
  return exportsObject;
}

test('history is scoped, deduplicated, ordered and capped', async () => {
  const {appendHistory, latestHistoryReport, HISTORY_LIMIT} = load();
  let entries = [];
  for (let slot = 1; slot <= HISTORY_LIMIT + 1; slot++) entries = await appendHistory(entries, report(slot), now);
  assert.equal(entries.length, HISTORY_LIMIT);
  assert.equal(entries.at(-1).report.coverage[0].slot, 2);
  assert.equal(await appendHistory(entries, report(HISTORY_LIMIT + 1), now), entries);
  assert.equal(await appendHistory(entries, report(1), now), entries);
  assert.equal(latestHistoryReport(entries, 'other', 'devnet'), null);
  assert.equal(latestHistoryReport(entries, 'wallet', 'mainnet-beta'), null);
  assert.equal(latestHistoryReport(entries, 'wallet', 'devnet').coverage[0].slot, HISTORY_LIMIT + 1);
});

test('history v5 retains independent Token-2022 evidence and excludes partial reads as a baseline', async () => {
  const {appendHistory, latestHistoryToken2022, encodeHistory, decodeHistory} = load();
  const r = report(100);
  r.coverage[0] = {program: legacy, status: 'unavailable', slot: null};
  r.token2022Authorities = {version: 'token2022-authority-v1', status: 'complete', accountSlot: 100, mintSlot: 103,
    accounts: [{account: 'token', mint: 'mint', state: 'initialized', closeAuthority: null, extensions: []}],
    mints: [{mint: 'mint', mintAuthority: null, freezeAuthority: null, mintCloseAuthority: null, permanentDelegate: 'authority',
      transferHookAuthority: null, transferHookProgram: null, extensions: ['PermanentDelegate']}]};
  let entries = await appendHistory([], r, now);
  assert.equal(entries[0].digestVersion, 5);
  assert.equal(await appendHistory(entries, r, now), entries);
  const partial = {...report(101), token2022Authorities: {...r.token2022Authorities, status: 'partial', accountSlot: 101, mintSlot: null, mints: []}};
  entries = await appendHistory(entries, partial, now);
  const roundTrip = decodeHistory(encodeHistory(entries), now);
  assert.equal(roundTrip.length, 2);
  assert.equal(latestHistoryToken2022(roundTrip, 'wallet', 'devnet').token2022Authorities.accountSlot, 100);
  assert.equal(latestHistoryToken2022(roundTrip, 'wallet', 'mainnet-beta'), null);
});

test('digest describes permission state, independent of slot and list ordering', async () => {
  const {appendHistory} = load();
  const r = report(100);
  r.delegates.push({...r.delegates[0], account: 'another'});
  const r2 = {...report(101), delegates: r.delegates.toReversed()};
  let entries = await appendHistory([], r, now);
  entries = await appendHistory(entries, r2, now);
  assert.match(entries[0].digest, /^[a-f0-9]{64}$/);
  assert.equal(entries[0].digest, entries[1].digest);
  const frozen = report(102);
  frozen.delegates = r.delegates.map(d => d.account === 'account' ? {...d, state: 'frozen'} : d);
  const withFreeze = await appendHistory(entries, frozen, now);
  assert.equal(withFreeze[0].digestVersion, 2);
  assert.notEqual(withFreeze[0].digest, withFreeze[1].digest);
  entries = await appendHistory(entries, report(102, 'wallet', '60'), now);
  assert.notEqual(entries[0].digest, entries[1].digest);
});

test('history round trips, expires, and rejects invalid envelopes', async () => {
  const {appendHistory, encodeHistory, decodeHistory, HISTORY_TTL_MS} = load();
  const entries = await appendHistory([], report(100), now);
  const raw = encodeHistory(entries);
  assert.equal(decodeHistory(raw, now).length, 1);
  assert.equal(decodeHistory(raw, now)[0].digestVersion, 2);
  const old = {...entries[0]};
  delete old.digestVersion;
  assert.equal(decodeHistory(encodeHistory([old]), now)[0].digestVersion, undefined);
  assert.equal(decodeHistory(encodeHistory([{...old, digestVersion: 99}]), now), null);
  assert.equal(decodeHistory(raw, now + HISTORY_TTL_MS + 1).length, 0);
  assert.equal(decodeHistory('{', now), null);
  assert.equal(decodeHistory('{"version":2,"entries":[]}', now), null);
  assert.equal(decodeHistory(encodeHistory([{...entries[0], digest: 'forged'}]), now), null);
});

test('a quota or permissions failure cannot replace the stored result', () => {
  const {writeHistory} = load();
  assert.equal(writeHistory({setItem() {throw new Error('quota');}}, []), false);
  let written;
  assert.equal(writeHistory({setItem(_key, value) {written = value;}}, []), true);
  assert.equal(JSON.parse(written).entries.length, 0);
});

test('close-authority digest retains the inventory and changes when explicit authority changes', async () => {
  const {appendHistory, decodeHistory, encodeHistory} = load();
  const before = {...report(100), closeAuthorities: {version: 'legacy-close-v1', accounts: [{account: 'account', mint: 'mint', authority: null}]}};
  const after = {...report(101), closeAuthorities: {version: 'legacy-close-v1', accounts: [{account: 'account', mint: 'mint', authority: 'third-party'}]}};
  const entries = await appendHistory(await appendHistory([], before, now), after, now);
  assert.equal(entries[0].digestVersion, 3);
  assert.notEqual(entries[0].digest, entries[1].digest);
  assert.equal(decodeHistory(encodeHistory(entries), now)[0].report.closeAuthorities.accounts[0].authority, 'third-party');
});
