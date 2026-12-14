const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');
const {getBase58Encoder, getBase58Decoder} = require('@solana/kit');
const {TOKEN_PROGRAM_ADDRESS: SPL} = require('@solana-program/token');

function load() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/dfx-position.ts`],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false});
  const module = {exports: {}};
  new Function('module', 'require', bundle.text)(module, require);
  return module.exports;
}
const encode = getBase58Encoder();
const addr = n => getBase58Decoder().decode(Buffer.alloc(32,n));
const put = (bytes, value, offset) => bytes.set(encode.encode(value),offset);
const raw = (owner, bytes, executable = false) => ({owner, executable, data: [bytes.toString('base64'),'base64']});
const wallet = addr(1);
const loader = 'BPFLoaderUpgradeab1e11111111111111111111111';
const baseSlot = 475813000;

function fixture(scope) {
  const mint = Buffer.alloc(82);
  mint[44] = 6; mint[45] = 1;
  const program = Buffer.alloc(36);
  program.writeUInt32LE(2); put(program,scope.programData,4);
  const config = Buffer.alloc(179);
  config.set([155,12,170,224,30,250,204,130,254]);
  put(config,scope.mint,41); put(config,scope.usdtMint,73); put(config,scope.vault,105);
  config[177] = 1;
  const programData = Buffer.alloc(13);
  programData.writeUInt32LE(3); programData.writeBigUInt64LE(BigInt(scope.deploymentSlot),4);
  const makeToken = (mint, owner, amount, state = 1) => {
    const b = Buffer.alloc(165);
    put(b,mint,0); put(b,owner,32); b.writeBigUInt64LE(amount,64); b[108] = state;
    return b;
  };
  const vault = makeToken(scope.usdtMint,scope.config,1n);
  const holding = (amount, state, owner = wallet, mint = scope.mint, key = addr(2)) =>
    ({pubkey: key, account: raw(SPL,makeToken(mint,owner,amount,state))});
  const reads = () => ({
    anchor: {slot: baseSlot, accounts: [raw(SPL,mint),raw(loader,program,true),raw(scope.program,config),raw(SPL,vault)]},
    deployment: {slot: baseSlot + 1, accounts: [raw(loader,programData)]},
    holdings: {slot: baseSlot + 2, accounts: [holding(1000001n)]},
  });
  return {mint, program, config, vault, programData, holding, reads};
}

test('reports only exact independently verified recovery position, bounded no-match and a restricted balance', () => {
  const {evaluateDfxPosition: evaluate, DFX_SCOPE: scope} = load();
  const {reads, holding} = fixture(scope);
  const ok = evaluate(wallet,'mainnet-beta',reads());
  assert.equal(ok.state,'current_position');
  assert.deepEqual(ok.position,{balanceRaw:'1000001',frozenRaw:'0',accountCount:1,decimals:6});
  assert.equal(ok.evidence.accountSlot,baseSlot+2);
  assert.equal(ok.evidence.deploymentSlot,scope.deploymentSlot);
  const input = reads();
  input.holdings.accounts = [holding(0n)];
  assert.equal(evaluate(wallet,'mainnet-beta',input).state,'no_match');
  input.holdings.accounts = [];
  assert.equal(evaluate(wallet,'mainnet-beta',input).state,'no_match');
  input.holdings.accounts = [holding(10n,2)];
  assert.equal(evaluate(wallet,'mainnet-beta',input).state,'restricted_position');
  assert.equal(evaluate(wallet,'devnet',input).state,'unsupported');
});

test('wrong deployment, paused or misbound pool, and stale or misordered reads cannot establish a position', () => {
  const {evaluateDfxPosition: evaluate, DFX_SCOPE: scope} = load();
  for (const corrupt of [
    f => f.programData.writeBigUInt64LE(1n,4),
    f => f.config.fill(0,0,8),
    f => f.config[178] = 1,
    f => put(f.config,addr(3),105),
    f => put(f.vault,addr(3),32),
    f => put(f.program,addr(3),4),
    f => f.mint[44] = 9,
    f => f.mint[0] = 1,
  ]) {
    const f = fixture(scope);
    corrupt(f);
    assert.equal(evaluate(wallet,'mainnet-beta',f.reads()).state,'incomplete');
  }
  const {reads} = fixture(scope);
  for (const change of [
    r => r.deployment.slot = r.anchor.slot - 1,
    r => r.holdings.slot = r.anchor.slot + 100,
    r => r.holdings.slot = r.anchor.slot,
    r => r.anchor.accounts[2] = null,
    r => r.deployment.accounts.push(r.deployment.accounts[0]),
    r => r.anchor.slot = scope.deploymentSlot - 1,
  ]) {
    const input = reads(); change(input);
    assert.equal(evaluate(wallet,'mainnet-beta',input).state,'incomplete');
  }
});

test('malformed, spoofed, uninitialized, duplicate or oversized holdings cannot become no-match', () => {
  const {evaluateDfxPosition: evaluate, DFX_SCOPE: scope} = load();
  const {reads, holding} = fixture(scope);
  for (const accounts of [
    [holding(1n,0)], [holding(1n,1,addr(9))], [holding(1n,1,wallet,addr(9))],
    [holding(1n),holding(2n)], Array.from({length:21},(_,i)=>holding(1n,1,wallet,scope.mint,addr(i+2))),
    [{...holding(1n), account:{...holding(1n).account, owner:addr(7)}}],
  ]) {
    const input = reads(); input.holdings.accounts = accounts;
    assert.equal(evaluate(wallet,'mainnet-beta',input).state,'incomplete');
  }
});
