const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const kit = require('@solana/kit');
const token = require('@solana-program/token');

const mint = 'So11111111111111111111111111111111111111112';
const authority = 'Vote111111111111111111111111111111111111111';
function load() {
  const exports = {};
  const source = readFileSync(`${__dirname}/mint-state.ts`, 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  }).outputText, {exports, require, Buffer});
  return exports;
}
function fixture() {
  const bytes = token.getMintEncoder().encode({mintAuthority: kit.none(), supply: 10n, decimals: 9,
    isInitialized: true, freezeAuthority: kit.some(kit.address(authority))});
  return {owner: token.TOKEN_PROGRAM_ADDRESS, executable: false, data: [Buffer.from(bytes).toString('base64'), 'base64']};
}
test('official legacy mint evidence distinguishes unset and recorded authorities', () => {
  const {evaluateMintAuthorities} = load();
  const result = evaluateMintAuthorities([mint], {slot: 105, accounts: [fixture()]}, 104);
  assert.equal(result.status, 'complete');
  assert.equal(result.slot, 105);
  assert.equal(result.mints[0].mint, mint);
  assert.equal(result.mints[0].mintAuthority, null);
  assert.equal(result.mints[0].freezeAuthority, authority);
});
test('wrong program, malformed COption, noninitialized and missing state cannot become null authorities', () => {
  const {evaluateMintAuthorities} = load();
  const corrupt = fixture();
  const bytes = Buffer.from(corrupt.data[0], 'base64');
  bytes.writeUInt32LE(2, 46);
  corrupt.data[0] = bytes.toString('base64');
  const uninitialized = fixture();
  const flags = Buffer.from(uninitialized.data[0], 'base64');
  flags[45] = 0;
  uninitialized.data[0] = flags.toString('base64');
  for (const item of [null, corrupt, uninitialized, {...fixture(), owner: authority}]) {
    const r = evaluateMintAuthorities([mint], {slot: 105, accounts: [item]}, 104);
    assert.equal(r.status, 'partial');
    assert.equal(r.mints.length, 0);
  }
  assert.equal(evaluateMintAuthorities([mint], {slot: 103, accounts: [fixture()]}, 104).status, 'unavailable');
  assert.equal(evaluateMintAuthorities([mint], {slot: 105, accounts: []}, 104).status, 'unavailable');
});
