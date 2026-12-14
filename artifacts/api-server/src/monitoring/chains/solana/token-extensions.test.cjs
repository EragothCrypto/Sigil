const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const kit = require('@solana/kit');
const token = require('@solana-program/token-2022');

const wallet = kit.address('Vote111111111111111111111111111111111111111');
const mint = kit.address('So11111111111111111111111111111111111111112');
const zero = kit.address('11111111111111111111111111111111');
function load() {
  const exports = {};
  const source = readFileSync(`${__dirname}/token-extensions.ts`, 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  }).outputText, {exports, require, Buffer});
  return exports;
}
const evidence = bytes => ({owner: token.TOKEN_2022_PROGRAM_ADDRESS, executable: false,
  data: [Buffer.from(bytes).toString('base64'), 'base64']});
const mintBytes = extensions => Buffer.from(token.getMintEncoder().encode({
  mintAuthority: kit.some(wallet), freezeAuthority: kit.none(), supply: 5n, decimals: 0, isInitialized: true,
  extensions: extensions.length ? kit.some(extensions) : kit.none(),
}));
const accountBytes = extensions => Buffer.from(token.getTokenEncoder().encode({
  mint, owner: wallet, amount: 5n, delegate: kit.none(), state: token.AccountState.Initialized,
  isNative: kit.none(), delegatedAmount: 0n, closeAuthority: kit.none(),
  extensions: extensions.length ? kit.some(extensions) : kit.none(),
}));
const permanent = token.extension('PermanentDelegate', {delegate: wallet});

test('records selected Token-2022 mint configuration without treating zero optional keys as addresses', () => {
  const {decodeToken2022Mint} = load();
  const r = decodeToken2022Mint(evidence(mintBytes([permanent,
    token.extension('MintCloseAuthority', {closeAuthority: zero}),
    token.extension('TransferHook', {authority: wallet, programId: zero}),
  ])));
  assert.equal(r.mintAuthority, wallet);
  assert.equal(r.freezeAuthority, null);
  assert.equal(r.permanentDelegate, wallet);
  assert.equal(r.mintCloseAuthority, null);
  assert.equal(r.transferHookAuthority, wallet);
  assert.equal(r.transferHookProgram, null);
  assert.deepEqual([...r.extensions], ['MintCloseAuthority', 'PermanentDelegate', 'TransferHook']);
  assert.equal(decodeToken2022Mint(evidence(mintBytes([]))).permanentDelegate, null);
});

test('binds a Token-2022 account to its wallet and rejects mint extensions on an account', () => {
  const {decodeToken2022Account} = load();
  const row = evidence(accountBytes([token.extension('ImmutableOwner', {})]));
  const r = decodeToken2022Account(row, wallet);
  assert.equal(r.mint, mint);
  assert.equal(r.closeAuthority, null);
  assert.equal(r.state, 'initialized');
  assert.deepEqual([...r.extensions], ['ImmutableOwner']);
  assert.throws(() => decodeToken2022Account(row, zero));
  assert.throws(() => decodeToken2022Account(evidence(accountBytes([permanent])), wallet));
});

test('wrong owners, duplicate and malformed TLVs cannot establish unset authority', () => {
  const {decodeToken2022Mint} = load();
  const valid = mintBytes([permanent]);
  const unknown = Buffer.from(valid); unknown.writeUInt16LE(65535, 166);
  const oversized = Buffer.from(valid); oversized.writeUInt16LE(33, 168);
  const padded = Buffer.from(valid); padded[82] = 1;
  for (const bytes of [unknown, oversized, padded, valid.subarray(0, -1), mintBytes([permanent, permanent]),
    mintBytes([token.extension('ImmutableOwner', {})])]) {
    assert.throws(() => decodeToken2022Mint(evidence(bytes)));
  }
  assert.throws(() => decodeToken2022Mint({...evidence(valid), owner: wallet}));
});

test('wallet inventory binds unique accounts and pins lookup to its finalized slot', async () => {
  const {readToken2022Authorities} = load();
  const item = {pubkey: zero, account: evidence(accountBytes([]))};
  let calls = 0;
  const read = async (mints, minSlot) => {
    calls++;
    assert.deepEqual([...mints], [mint]);
    assert.equal(minSlot, 100);
    return {slot: 101, accounts: [evidence(mintBytes([permanent]))]};
  };
  const result = await readToken2022Authorities(wallet, {slot: 100, accounts: [item, {...item, pubkey: wallet}]}, read);
  assert.equal(calls, 1);
  assert.equal(result.status, 'complete');
  assert.equal(result.accountSlot, 100);
  assert.equal(result.mintSlot, 101);
  assert.equal(result.accounts.length, 2);
  assert.equal(result.mints[0].permanentDelegate, wallet);

  const duplicate = await readToken2022Authorities(wallet, {slot: 100, accounts: [item, item]}, read);
  assert.equal(duplicate.status, 'partial');
  assert.equal(duplicate.mintSlot, null);
  assert.equal(calls, 1);
});

test('stale, missing, and unavailable mint reads do not imply no Token-2022 authority', async () => {
  const {readToken2022Authorities} = load();
  const input = {slot: 100, accounts: [{pubkey: zero, account: evidence(accountBytes([]))}]};
  for (const lookup of [
    async () => ({slot: 99, accounts: [evidence(mintBytes([]))]}),
    async () => ({slot: 100, accounts: []}),
    async () => ({slot: 100, accounts: [null]}),
    async () => {throw Error('unavailable');},
  ]) {
    const result = await readToken2022Authorities(wallet, input, lookup);
    assert.equal(result.status, 'partial');
    assert.equal(result.accounts.length, 1);
    assert.equal(result.mints.length, 0);
  }
  const empty = await readToken2022Authorities(wallet, {slot: 100, accounts: []}, async () => {
    assert.fail('empty inventory must not call RPC');
  });
  assert.equal(empty.status, 'complete');
  assert.equal(empty.mintSlot, null);
});
