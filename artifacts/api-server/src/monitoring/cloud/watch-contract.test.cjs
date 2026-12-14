const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load() {
  const exports = {};
  const source = readFileSync(`${__dirname}/watch-contract.ts`, 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  }).outputText, {exports, require});
  return exports;
}

const wallet = '0x' + 'A'.repeat(40);
const row = {chain: 'eip155:1', address: wallet, label: '  My watch  '};
const consent = {affirmed: true, version: 'cloud-watch-v1'};

test('accepts only explicit current consent and an exact bounded selection', () => {
  const {parseWatchSelection} = load();
  for (const body of [null, {watches: [row]}, {consent: {...consent, affirmed: false}, watches: [row]},
    {consent: {...consent, version: 'old'}, watches: [row]}, {consent, watches: []},
    {consent, watches: Array(21).fill(row)}, {consent, watches: [row], accountId: 'not a client field'},
    {consent, watches: [{...row, accountId: 'not a client field'}]}]) {
    assert.equal(parseWatchSelection(body), null);
  }
  const result = parseWatchSelection({consent, watches: [row]});
  assert.equal(result.watches[0].address, wallet.toLowerCase());
  assert.equal(result.watches[0].label, 'My watch');
});

test('rejects canonical duplicates, unsupported chains and invalid Solana public keys', () => {
  const {parseWatchSelection} = load();
  for (const watches of [[row, {...row, address: wallet.toLowerCase()}], [{...row, chain: 'eip155:2'}],
    [{...row, chain: 'solana:mainnet-beta', address: '1'.repeat(33)}], [{...row, label: 'Bad\nLabel'}]]) {
    assert.equal(parseWatchSelection({consent, watches}), null);
  }
  const solana = {...row, chain: 'solana:mainnet-beta', address: 'So11111111111111111111111111111111111111112'};
  assert.equal(parseWatchSelection({consent, watches: [solana]}).watches[0].address, solana.address);
});
