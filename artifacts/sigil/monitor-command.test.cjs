const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load() {
  const exports = {};
  const source = readFileSync(`${__dirname}/src/lib/monitor-command.ts`, 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText,
    {exports, URLSearchParams});
  return exports.buildMonitorCommand;
}

const now = Date.parse('2026-11-24T12:00:00Z');
const at = offset => new Date(now + offset).toISOString();
const address = '0x0000000000000000000000000000000000000001';
const wallet = 'HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ';
const evm = (id, fields) => ({id, label: id, address, network: 'mainnet', status: 'unchecked', ...fields});
const summary = {totalActive: 1, high: 1, critical: 0, unlimited: 0};
const solana = (slot, fields) => ({report: {wallet, cluster: 'mainnet-beta', generatedAt: at(-1000),
  status: 'partial', delegates: [], coverage: [{slot}], ...fields}});

test('no saved evidence does not imply a checked or safe watchlist', () => {
  const result = load()([], [], now);
  assert.equal(result.rows.length, 0);
  assert.equal(result.actions.length, 0);
  assert.equal(result.gaps, 0);
});

test('mixed coverage prioritizes review and keeps stale, unavailable and unchecked distinct', () => {
  const result = load()([
    evm('unscanned'),
    evm('old', {status: 'high-risk', coverageStatus: 'limited', lastCheckedAt: at(-86400001), approvalSummary: summary}),
    evm('rpc failure', {status: 'unavailable', coverageStatus: 'unavailable', lastCheckedAt: at(-1000)}),
    evm('review', {status: 'high-risk', coverageStatus: 'limited', lastCheckedAt: at(-1000), approvalSummary: summary}),
    evm('future', {status: 'clean', coverageStatus: 'limited', lastCheckedAt: at(60001), approvalSummary: summary}),
  ], [solana(12, {}), solana(11, {status: 'review', delegates: [{}]})], now);
  const states = new Map(result.rows.map(row => [row.label, row.state]));
  assert.equal(states.get('old'), 'stale');
  assert.equal(states.get('rpc failure'), 'unavailable');
  assert.equal(states.get('unscanned'), 'unchecked');
  assert.equal(states.get('future'), 'unchecked');
  assert.equal(result.rows.length, 6);
  assert.equal(result.rows.find(row => row.address === wallet).state, 'partial');
  const solanaRow = result.rows.find(row => row.address === wallet);
  assert.equal(solanaRow.historyHref, `/solana?wallet=${wallet}&cluster=mainnet-beta&view=history`);
  assert.equal(result.rows.find(row => row.label === 'review').historyHref, undefined);
  assert.equal(result.actions[0].label, 'review');
  assert.equal(result.gaps, 6);
});
