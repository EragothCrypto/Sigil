const assert = require('node:assert/strict');
const {test} = require('node:test');
const {buildSync} = require('esbuild');
const {getAddressDecoder} = require('@solana/kit');

function load() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/devnet-provider-check.ts`],
    bundle: true, platform: 'node', packages: 'external', format: 'cjs', write: false});
  const fixture = {exports: {}};
  new Function('module', 'exports', 'require', bundle.text)(fixture, fixture.exports, require);
  return fixture.exports;
}

const wallet = '11111111111111111111111111111111';
const delegate = getAddressDecoder().decode(Buffer.alloc(32, 8));
const legacy = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const token = Buffer.alloc(165);
token.writeBigUInt64LE(500n, 64);
token.writeUInt32LE(1, 72);
token.fill(8, 76, 108);
token[108] = 1;
token.writeBigUInt64LE(250n, 121);

test('Devnet qualification needs a positive fixture and progressing finalized slots; 429 stops further reads', async () => {
  const {checkDevnetProvider} = load();
  let mode = 'positive';
  let calls = 0;
  const run = revoked => checkDevnetProvider({wallet, delegate, revoked}, async (_url, {body}) => {
    calls++;
    if (mode === 'limited') return new Response(null, {status: 429});
    const {id, method, params} = JSON.parse(body);
    const data = Buffer.from(token);
    if (mode === 'revoked') {data.fill(0, 72, 108); data.writeBigUInt64LE(0n, 121);}
    const accounts = mode !== 'empty' && params[1]?.programId === legacy ? [{pubkey: delegate,
      account: {owner: legacy, executable: false, data: [data.toString('base64'), 'base64']}}] : [];
    return Response.json({jsonrpc: '2.0', id, result: method === 'getGenesisHash' ? genesis : {
      context: {slot: mode === 'stalled' ? 400 : 400 + Math.floor((calls - 1) / 3)}, value: accounts,
    }});
  }, async () => {});
  const good = await run();
  assert.equal(good.outcome, 'fixture_observed');
  assert.equal(good.requests, 15);
  assert.equal(good.completedSamples, 5);
  assert.ok(good.methods.every(method => method.samples === 5 && method.p95Ms >= method.p50Ms));
  assert.doesNotMatch(JSON.stringify(good), new RegExp(wallet + '|' + delegate));
  mode = 'empty';
  assert.equal((await run()).outcome, 'fixture_not_established');
  const prior = {account: delegate, mint: wallet};
  assert.equal((await run(prior)).outcome, 'fixture_not_established', 'missing account is not a revocation');
  mode = 'positive';
  assert.equal((await run(prior)).outcome, 'fixture_not_established', 'active delegate is not a revocation');
  mode = 'revoked';
  assert.equal((await run(prior)).outcome, 'revocation_observed');
  mode = 'stalled';
  assert.equal((await run()).outcome, 'finalized_progress_not_observed');
  mode = 'limited';
  const limited = await run();
  assert.equal(limited.outcome, 'rate_limited');
  assert.equal(limited.requests, 1);
});
