const assert = require('node:assert/strict');
const {test} = require('node:test');
const {buildSync} = require('esbuild');

function load() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/devnet-pilot-transport.ts`],
    bundle: true, platform: 'node', packages: 'external', format: 'cjs', write: false});
  const fixture = {exports: {}};
  new Function('module', 'exports', 'require', bundle.text)(fixture, fixture.exports, require);
  return fixture.exports;
}

test('the explicit Devnet transport supports only bounded approved reads and redacts transport failures', async () => {
  const {createDevnetPilotTransport} = load();
  const origin = 'https://rpc.example.test';
  const canonical = 'https://api.devnet.solana.com';
  const controller = new AbortController();
  const expected = `${origin}/solana?api-key=fixture-secret`;
  const init = (method = 'getGenesisHash', params = []) => ({method: 'POST', signal: controller.signal,
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
  const seen = [];
  const transport = createDevnetPilotTransport({origin, endpoint: expected}, async (url, request) => {
    seen.push([url, request]);
    return new Response(null, {status: 429});
  });
  assert.equal((await transport(canonical, init())).status, 429, 'provider cooldown must still see HTTP 429');
  const wallet = '11111111111111111111111111111111';
  const read = program => init('getTokenAccountsByOwner', [wallet, {programId: program}, {encoding: 'base64', commitment: 'finalized'}]);
  await transport(canonical, read('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'));
  await transport(canonical, read('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'));
  for (const [url, request] of seen) {
    assert.equal(url, expected);
    assert.equal(request.redirect, 'error');
    assert.equal(request.signal, controller.signal);
    assert.deepEqual(request.headers, {'Content-Type': 'application/json'});
  }
  await assert.rejects(() => transport('https://api.mainnet.solana.com', init()), /^Error: pilot_rpc_request_refused$/);
  await assert.rejects(() => transport(canonical, init('sendTransaction')), /pilot_rpc_request_refused/);
  await assert.rejects(() => transport(canonical, read(wallet)), /pilot_rpc_request_refused/);
  await assert.rejects(() => transport(canonical, {...init(), body: '[]'}), /pilot_rpc_request_refused/);
  assert.equal(seen.length, 3);
  for (const endpoint of ['http://rpc.example.test/solana', 'https://evil.example.test/solana',
    'https://user:password@rpc.example.test/solana', `${origin}/solana#fragment`]) {
    assert.throws(() => createDevnetPilotTransport({origin, endpoint}, () => {}), /^Error: invalid_pilot_rpc_config$/);
  }
  const failing = createDevnetPilotTransport({origin, endpoint: expected}, async () => {
    throw new Error(`request to ${expected} failed`);
  });
  await assert.rejects(() => failing(canonical, init()), error =>
    error.message === 'pilot_rpc_unavailable' && error.cause === undefined);
});
