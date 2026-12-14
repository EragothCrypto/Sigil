const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');
const {getBase58Decoder} = require('@solana/kit');

function load() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/history-evidence.ts`],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false});
  const module = {exports: {}};
  new Function('module', 'require', bundle.text)(module, require);
  return module.exports;
}

const base58 = getBase58Decoder();
const signature = byte => base58.decode(Buffer.alloc(64, byte));
const address = byte => base58.decode(Buffer.alloc(32, byte));
const signer = address(5);
const protocol = address(6);
const otherProgram = address(7);
const row = (byte, slot) => ({signature: signature(byte), slot, confirmationStatus: 'finalized', err: null});

test('history pages reject overrun, repeat cursor, nonfinalized and reverse ordering', () => {
  const {parseFinalizedHistoryPage: parse} = load();
  const a = row(1, 50);
  const b = row(2, 49);
  assert.deepEqual(parse([a,b], 2), {entries: [{signature: a.signature, slot: 50, succeeded: true},
    {signature: b.signature, slot: 49, succeeded: true}], next: {signature: b.signature, slot: 49}});
  assert.equal(parse([a,b], 1), null);
  assert.equal(parse([b,a], 2), null);
  assert.equal(parse([a,a], 2), null);
  assert.equal(parse([b], 2, {signature: b.signature, slot: 49}), null);
  assert.equal(parse([a], 2, {signature: b.signature, slot: 49}), null);
  assert.equal(parse([{...a, confirmationStatus: 'confirmed'}], 2), null);
  assert.equal(parse([{...a, signature: address(2)}], 2), null);
  assert.deepEqual(parse([row(3,49)], 2, {signature: b.signature, slot: 49}).next, null);
});

function fixture({top = [], inner = [], walletSigner = true, error = null} = {}) {
  return {slot: 50, transaction: {signatures: [signature(1)], message: {
    accountKeys: [{pubkey: signer, signer: walletSigner}, {pubkey: protocol, signer: false},
      {pubkey: otherProgram, signer: false}],
    instructions: top,
  }}, meta: {err: error, innerInstructions: inner}};
}

const expected = {signature: signature(1), slot: 50, wallet: signer, program: protocol};
const protocolIx = {programId: protocol, accounts: [signer], data: '1'};
const otherIx = {programId: otherProgram, accounts: [signer], data: '1'};

test('an actual scoped invocation is different from a listed program or an unrelated signer', () => {
  const {inspectFinalizedInvocation: inspect} = load();
  assert.deepEqual(inspect(fixture({top: [protocolIx]}), expected), {state: 'observed', invocation: 'top_level'});
  assert.deepEqual(inspect(fixture({top: [otherIx], inner: [{index: 0, instructions: [protocolIx]}]}), expected),
    {state: 'observed', invocation: 'inner'});
  assert.deepEqual(inspect(fixture({top: [otherIx]}), expected), {state: 'not_observed'});
  assert.deepEqual(inspect(fixture({top: [{...protocolIx, accounts: [otherProgram]}]}), expected), {state: 'not_observed'});
  assert.deepEqual(inspect(fixture({top: [protocolIx], walletSigner: false}), expected), {state: 'not_observed'});
});

test('unknown receipt, absent trace, malformed matching instruction and mismatched receipt are incomplete', () => {
  const {inspectFinalizedInvocation: inspect} = load();
  for (const candidate of [null, {...fixture(), slot: 49}, fixture({top: [otherIx], inner: null}),
    fixture({top: [{programId: protocol, parsed: {arbitrary: signer}}]}),
    fixture({top: [otherIx], inner: [{index: 3, instructions: [protocolIx]}]})]) {
    assert.deepEqual(inspect(candidate, expected), {state: 'incomplete'});
  }
  assert.deepEqual(inspect(fixture({top: [protocolIx], error: {InstructionError: [0,'InvalidArgument']}}), expected),
    {state: 'not_observed'});
});

test('collector preserves proven entries and makes cursor, budget and receipt gaps explicit', async () => {
  const {collectFinalizedHistory} = load();
  const options = {wallet: signer, program: protocol};
  const pageCalls = [];
  const receipts = [];
  const result = await collectFinalizedHistory(options, {
    readHistoryPage: async (_wallet, limit, before) => {
      assert.equal(limit, 2);
      pageCalls.push(before ?? null);
      return before ? [row(3,48),row(4,47)] : [row(1,50),row(2,49)];
    },
    readHistoryReceipt: async id => {
      receipts.push(id);
      return id === signature(1) ? fixture({top: [protocolIx]}) : null;
    },
  });
  assert.deepEqual(pageCalls, [null,signature(2)]);
  assert.deepEqual(receipts, [signature(1),signature(2),signature(3)]);
  assert.deepEqual(result, {coverage: 'partial', pagesRead: 2, signaturesChecked: 4, receiptsRead: 3,
    observed: [{signature: signature(1), slot: 50, invocation: 'top_level'}],
    next: {signature: signature(4), slot: 47}, gaps: ['page_budget','receipt_unavailable','receipt_budget']});
});

test('collector distinguishes a malformed or unavailable first page from an empty bounded lookup', async () => {
  const {collectFinalizedHistory} = load();
  const options = {wallet: signer, program: protocol};
  const readHistoryReceipt = async () => assert.fail('unexpected receipt');
  for (const readHistoryPage of [async () => {throw new Error('429');}, async () => [row(1, 1),row(1, 1)]]) {
    const result = await collectFinalizedHistory(options, {readHistoryPage, readHistoryReceipt});
    assert.equal(result.coverage, 'unavailable');
    assert.equal(result.pagesRead, 0);
    assert.deepEqual(result.observed, []);
  }
  const empty = await collectFinalizedHistory(options, {readHistoryPage: async () => [],readHistoryReceipt});
  assert.equal(empty.coverage, 'bounded');
  assert.equal(empty.pagesRead, 1);
  assert.deepEqual(empty.observed, []);
});
