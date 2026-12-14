const {test} = require('node:test');
const assert = require('node:assert/strict');
const {existsSync, readFileSync} = require('node:fs');
const {EventEmitter} = require('node:events');
const ts = require('typescript');
const vm = require('node:vm');
function load(rpc) {
  const file = `${__dirname}/solana-monitor.ts`; assert.ok(existsSync(file), 'Solana route must exist');
  const exports = {}; const routes = [];
  const output = ts.transpileModule(readFileSync(file, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  const wallet = '11111111111111111111111111111111';
  vm.runInNewContext(output, {exports, AbortController, require(name) {
    if (name === 'express') return {Router: () => ({post: (path, handler) => routes.push({path, handler})})};
    if (name.endsWith('/rpc.js')) return {createSolanaRpc: () => rpc};
    if (name === '@solana-program/token') return {TOKEN_PROGRAM_ADDRESS: 'legacy'};
    if (name.endsWith('/mint-state.js')) return {
      MAX_MINT_ACCOUNTS: 32,
      unavailableMintAuthorities: () => ({status: 'unavailable'}),
      evaluateMintAuthorities: (mints, read, minSlot) => ({status: 'complete', mints, slot: read.slot, minSlot}),
    };
    if (name.endsWith('/token-extensions.js')) return {
      readToken2022Authorities: async (_, read, lookup) => {
        if (read.reason) return {status: 'unavailable'};
        if (!read.accounts.length) return {status: 'complete'};
        try { return {status: 'complete', mintSlot: (await lookup(read.accounts.map(row => row.mint), read.slot)).slot}; }
        catch { return {status: 'partial'}; }
      },
    };
    assert.ok(name.endsWith('/wallet-state.js'), name);
    return {
      validSolanaAddress: value => value === wallet,
      TOKEN_2022_PROGRAM: 'token2022',
      evaluateSolanaWallet: (wallet, cluster, reads) => ({
        wallet, cluster, reads,
        coverage: [{status: reads.legacy.reason ? 'unavailable' : 'complete', slot: reads.legacy.slot ?? null}],
        closeAuthorities: {accounts: reads.legacy.accounts ?? []},
      }),
    };
  }});
  return {exports, routes};
}
test('genesis failure establishes no account result and never becomes empty success', async () => {
  let reads = 0;
  const {exports} = load({verifyCluster: async () => {throw Error('secret provider payload');}, readAccounts: async () => {reads++;}});
  const report = await exports.scanSolanaWallet('11111111111111111111111111111111', 'devnet');
  assert.equal(reads, 0);
  assert.equal(report.reads.legacy.reason, 'solana_cluster_unavailable');
  assert.equal(report.reads.token2022.reason, 'solana_cluster_unavailable');
  assert.equal(report.mintAuthorities.status, 'unavailable');
  assert.equal(report.token2022Authorities.status, 'unavailable');
  assert.equal(report.walletOwner.status, 'unavailable');
});
test('both token programs queried, individual failure remains scoped unavailable', async () => {
  const programs = [];
  const {exports} = load({verifyCluster: async () => {}, readAccounts: async (_, program) => {programs.push(program); if (program === 'token2022') throw Error(); return {slot: 1, accounts: []};}});
  const report = await exports.scanSolanaWallet('11111111111111111111111111111111', 'devnet');
  assert.deepEqual(programs.sort(), ['legacy', 'token2022']);
  assert.equal(report.reads.legacy.slot, 1);
  assert.equal(report.reads.token2022.reason, 'solana_rpc_unavailable');
  assert.equal(report.mintAuthorities.status, 'complete');
  assert.equal(report.mintAuthorities.slot, 1);
});
test('mint lookup uses distinct legacy mints and its failure leaves account evidence intact', async () => {
  const wallet = '11111111111111111111111111111111';
  for (const fail of [false, true]) {
    let calls = 0;
    const {exports} = load({
      verifyCluster: async () => {},
      readAccounts: async (_, program) => ({slot: 10, accounts: program === 'legacy' ? [{mint: 'b'}, {mint: 'a'}, {mint: 'b'}] : []}),
      readMints: async (mints, minimumSlot) => {
        calls++;
        assert.deepEqual([...mints], ['a', 'b']);
        assert.equal(minimumSlot, 10);
        if (fail) throw Error('RPC unavailable');
        return {slot: 11, accounts: []};
      },
    });
    const report = await exports.scanSolanaWallet(wallet, 'devnet');
    assert.equal(calls, 1);
    assert.equal(report.reads.legacy.accounts.length, 3);
    assert.equal(report.mintAuthorities.status, fail ? 'unavailable' : 'complete');
    if (!fail) assert.equal(report.mintAuthorities.slot, 11);
  }
});
test('Token-2022 mint evidence survives an unavailable legacy read', async () => {
  const {exports} = load({
    verifyCluster: async () => {},
    readAccounts: async (_, program) => {
      if (program === 'legacy') throw Error('legacy unavailable');
      return {slot: 30, accounts: [{mint: 'token2022-mint'}]};
    },
    readMints: async (mints, minSlot) => {
      assert.deepEqual([...mints], ['token2022-mint']);
      assert.equal(minSlot, 30);
      return {slot: 31, accounts: []};
    },
    readWalletOwner: async account => ({status: 'observed', account, owner: account, slot: 32}),
  });
  const result = await exports.scanSolanaWallet('11111111111111111111111111111111', 'devnet');
  assert.equal(result.mintAuthorities.status, 'unavailable');
  assert.equal(result.token2022Authorities.mintSlot, 31);
  assert.equal(result.walletOwner.slot, 32);
});
test('route rejects invalid body before outbound work and sends no-store report for valid context', async () => {
  let reads = 0;
  const {routes} = load({verifyCluster: async () => {reads++;}, readAccounts: async () => ({slot: 1, accounts: []})});
  assert.equal(routes[0].path, '/monitor/v2/solana/scan');
  for (const body of [null, {}, {wallet: 'bad', cluster: 'devnet'}, {wallet: '11111111111111111111111111111111', cluster: 'http://attacker.invalid'}]) {
    const req = Object.assign(new EventEmitter(), {body}); const res = Object.assign(new EventEmitter(), {code: 200, status(code) {this.code = code; return this;}, json(value) {this.payload = value;}});
    await routes[0].handler(req, res); assert.equal(res.code, 400);
  }
  assert.equal(reads, 0);
  const req = Object.assign(new EventEmitter(), {body: {wallet: '11111111111111111111111111111111', cluster: 'devnet'}});
  const res = Object.assign(new EventEmitter(), {set(name, value) {this.header = [name, value]; return this;}, json(value) {this.payload = value;}});
  await routes[0].handler(req, res);
  assert.equal(res.payload.cluster, 'devnet');
  assert.deepEqual(res.header, ['Cache-Control', 'no-store']);
});
