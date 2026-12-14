const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync, existsSync} = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
const dfx = {cluster: 'mainnet-beta', mint: 'dfxQsZjikuu5DGXPgX7yEpRog74HT5cJgytT3i5iLtw',
  program: 'rdemKHu2ueeKkhwmM2GfJFaqD3zsrj7s3oGMN3dQMJT', programData: '2o512osFTgtM2rQApYqj5BdqZKTQPkd5RFqtXbr8JPhy',
  config: '3TvsXpJBndWoG48zoU5HrqYnc5FmDzoAU3w7wnPEXGWN', vault: 'ExnjbuQffXYtzKt5J6ErEyKeRbTpU8acBxSjqWAviR1W'};
function load(fetch) {
  assert.ok(existsSync(`${__dirname}/rpc.ts`), 'bounded Solana RPC module must exist');
  const exports = {};
  const output = ts.transpileModule(readFileSync(`${__dirname}/rpc.ts`, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(output, {exports, require: name => name === '@solana/kit' ? require(name) : ({DFX_SCOPE: dfx, MAX_MINT_ACCOUNTS: 32, TOKEN_PROGRAM_ADDRESS: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', TOKEN_2022_PROGRAM: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', validSolanaAddress: value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)}), fetch, AbortSignal, Response, TextDecoder, TextEncoder, URL, Set});
  return exports;
}
test('RPC accepts only read methods and validates response identity and cluster genesis', async () => {
  const calls = [];
  const module = load(async (url, options) => {
    const req = JSON.parse(options.body); calls.push(req);
    return Response.json({jsonrpc: '2.0', id: req.id, result: req.method === 'getGenesisHash' ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' : {context: {slot: 10}, value: []}});
  });
  const rpc = module.createSolanaRpc('devnet');
  await rpc.verifyCluster();
  const result = await rpc.readAccounts('11111111111111111111111111111111', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
  assert.equal(result.slot, 10);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params[2].encoding, 'base64');
  assert.equal(calls[1].params[2].commitment, 'finalized');
  await assert.rejects(rpc.call('sendTransaction', []));
  assert.equal(calls.length, 2);
});
test('mint lookup binds the requested ordered addresses to finalized coverage and a minimum slot', async () => {
  const mint = 'So11111111111111111111111111111111111111112';
  const requests = [];
  let slot = 105;
  const {createSolanaRpc} = load(async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    return Response.json({jsonrpc: '2.0', id: request.id, result: request.method === 'getGenesisHash'
      ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' : {context: {slot}, value: [null]}});
  });
  const rpc = createSolanaRpc('devnet');
  await assert.rejects(rpc.readMints([mint], 104));
  await rpc.verifyCluster();
  assert.throws(() => rpc.call('getMultipleAccounts', [[mint], {}]));
  await assert.rejects(rpc.readMints([mint, mint], 104));
  assert.equal((await rpc.readMints([mint], 104)).slot, 105);
  assert.deepEqual(requests[1].params, [[mint], {encoding: 'base64', commitment: 'finalized', minContextSlot: 104}]);
  slot = 103;
  await assert.rejects(rpc.readMints([mint], 104));
  assert.equal(requests.length, 3);
});
test('wrong genesis, malformed IDs, provider error and byte overflow fail closed', async () => {
  for (const response of [{jsonrpc: '2.0', id: 1, result: 'wrong'}, {jsonrpc: '2.0', id: 99, result: 'wrong'}, {jsonrpc: '2.0', id: 1, error: {code: 1}}, 'x'.repeat(524289)]) {
    const module = load(async () => typeof response === 'string' ? new Response(response) : Response.json(response));
    await assert.rejects(module.createSolanaRpc('devnet').verifyCluster());
  }
});
test('wallet owner lookup only requests finalized owner metadata and distinguishes missing from invalid', async () => {
  const wallet = 'So11111111111111111111111111111111111111112';
  const owner = '11111111111111111111111111111111';
  const requests = [];
  let value = {owner, executable: false, data: ['', 'base64'], lamports: 1};
  const {createSolanaRpc} = load(async (_url, options) => {
    const req = JSON.parse(options.body);
    requests.push(req);
    return Response.json({jsonrpc: '2.0', id: req.id, result: req.method === 'getGenesisHash'
      ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' : {context: {slot: 90}, value}});
  });
  const rpc = createSolanaRpc('devnet');
  await assert.rejects(() => rpc.readWalletOwner(wallet));
  await rpc.verifyCluster();
  assert.throws(() => rpc.call('getAccountInfo', [wallet]));
  await assert.rejects(() => rpc.readWalletOwner('invalid'));
  const evidence = await rpc.readWalletOwner(wallet);
  assert.equal(evidence.status, 'observed');
  assert.equal(evidence.account, wallet);
  assert.equal(evidence.owner, owner);
  assert.equal(evidence.slot, 90);
  assert.deepEqual(requests[1].params, [wallet, {encoding: 'base64', commitment: 'finalized', dataSlice: {offset: 0, length: 0}}]);
  value = null;
  assert.equal((await rpc.readWalletOwner(wallet)).status, 'missing');
  value = {owner, executable: true, data: ['', 'base64']};
  await assert.rejects(() => rpc.readWalletOwner(wallet));
  value = {owner, executable: false, data: ['YQ==', 'base64']};
  await assert.rejects(() => rpc.readWalletOwner(wallet));
});
test('cluster/address/program input is constrained; cancellation and HTTP429 are unavailable', async () => {
  let calls = 0;
  const module = load(async () => {calls++; return new Response('', {status: 429});});
  assert.throws(() => module.createSolanaRpc('https://attacker.invalid'));
  const rpc = module.createSolanaRpc('devnet');
  await assert.rejects(rpc.readAccounts('bad', 'bad'));
  assert.equal(calls, 0);
  await assert.rejects(rpc.verifyCluster());
  const controller = new AbortController(); controller.abort();
  const aborted = module.createSolanaRpc('devnet', controller.signal);
  await assert.rejects(aborted.verifyCluster());
  assert.equal(calls, 1);
});

test('history transport is finalized, bounds pagination, verifies genesis and forbids the generic history path', async () => {
  const requests = [];
  const {createSolanaRpc} = load(async (_url, options) => {
    const req = JSON.parse(options.body);
    requests.push(req);
    return Response.json({jsonrpc: '2.0', id: req.id, result: req.method === 'getGenesisHash'
      ? '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' : null});
  });
  const rpc = createSolanaRpc('mainnet-beta');
  const wallet = 'So11111111111111111111111111111111111111112';
  const cursor = require('@solana/kit').getBase58Decoder().decode(Buffer.alloc(64,2));
  await assert.rejects(() => rpc.readHistoryPage(wallet, 2));
  await rpc.verifyCluster();
  for (const call of [() => rpc.readHistoryPage(wallet, 21), () => rpc.readHistoryPage(wallet, 2, wallet), () => rpc.readHistoryReceipt(wallet)]) {
    await assert.rejects(call);
  }
  assert.throws(() => rpc.call('getSignaturesForAddress', [wallet]));
  assert.throws(() => rpc.call('getTransaction', [cursor]));
  await rpc.readHistoryPage(wallet, 2, cursor);
  await rpc.readHistoryReceipt(cursor);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[1].params, [wallet, {commitment: 'finalized', limit: 2, before: cursor}]);
  assert.deepEqual(requests[2].params, [cursor, {encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0}]);
});

test('DFX reads bind fixed ordered anchors, slices and minimum finalized slots; Devnet cannot use the adapter', async () => {
  const wallet = 'So11111111111111111111111111111111111111112';
  const requests = [];
  let regressed = false;
  const {createSolanaRpc} = load(async (_url, options) => {
    const req = JSON.parse(options.body);
    requests.push(req);
    const result = req.method === 'getGenesisHash'
      ? '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
      : {context: {slot: regressed && req.params[1].dataSlice ? 90 : 90 + req.id},
        value: (req.method === 'getMultipleAccounts' ? req.params[0] : []).map(() => null)};
    return Response.json({jsonrpc: '2.0', id: req.id, result});
  });
  const rpc = createSolanaRpc('mainnet-beta');
  await assert.rejects(() => createSolanaRpc('devnet').readDfxPosition(wallet));
  await assert.rejects(() => rpc.readDfxPosition(wallet));
  await rpc.verifyCluster();
  const result = await rpc.readDfxPosition(wallet);
  assert.equal(result.holdings.slot,94);
  assert.deepEqual(requests.slice(1).map(r=>r.params), [
    [[dfx.mint,dfx.program,dfx.config,dfx.vault],{encoding:'base64',commitment:'finalized'}],
    [[dfx.programData],{encoding:'base64',commitment:'finalized',minContextSlot:92,dataSlice:{offset:0,length:13}}],
    [wallet,{mint:dfx.mint},{encoding:'base64',commitment:'finalized',minContextSlot:93}],
  ]);
  regressed = true;
  const fresh = createSolanaRpc('mainnet-beta');
  await fresh.verifyCluster();
  await assert.rejects(() => fresh.readDfxPosition(wallet), /invalid_dfx/);
});
