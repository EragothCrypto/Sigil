const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(fetch) {
  const exports = {};
  const source = readFileSync(`${__dirname}/src/lib/cloud-settings.ts`, 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText,
    {exports, fetch, AbortSignal});
  return exports;
}

test('local import only includes explicitly selected addresses, labels and chain after current consent', () => {
  const {selectedCloudImport} = load();
  const first = {id: 'a', network: 'mainnet', address: '0x' + 'A'.repeat(40), label: ' Treasury ',
    approvalSummary: {secret: 'not shared'}, kind: 'wallet', createdAt: 'local only'};
  const second = {...first, id: 'b', network: 'base', label: 'Do not share'};
  assert.equal(selectedCloudImport([first, second], new Set(['a']), false, 'cloud-watch-v1'), null);
  assert.equal(selectedCloudImport([first, second], new Set(['a']), true, 'future-consent'), null);
  assert.equal(selectedCloudImport([first, second], new Set(['unknown']), true, 'cloud-watch-v1'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(selectedCloudImport([first, second], new Set(['a']), true, 'cloud-watch-v1'))), {
    consent: {affirmed: true, version: 'cloud-watch-v1'},
    watches: [{chain: 'eip155:1', address: '0x' + 'a'.repeat(40), label: 'Treasury'}],
  });
  assert.equal(selectedCloudImport([first, {...first, id: 'b'}], new Set(['a', 'b']), true, 'cloud-watch-v1'), null);
});

test('private client uses a fixed same-origin path and never follows redirects', async () => {
  const calls = [];
  const {cloudRequest} = load(async (url, init) => {
    calls.push([url, init]);
    return new Response(null, {status: 401});
  });
  await assert.rejects(() => cloudRequest('/watches', {csrf: 'ab', watchId: '../session', method: 'DELETE'}));
  assert.equal(calls.length, 0);
  await assert.rejects(() => cloudRequest('/export', {csrf: 'ab', method: 'POST'}), {status: 401});
  assert.equal(calls[0][0], '/cloud/api/export');
  assert.equal(calls[0][1].headers['X-Sigil-Csrf'], 'ab');
  assert.equal(calls[0][1].credentials, 'same-origin');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(calls[0][1].cache, 'no-store');
});

test('DFX request cannot change endpoint or combine capability suffixes', async () => {
  const calls = [];
  const {cloudRequest} = load(async (url, init) => {calls.push([url,init]); return new Response(null,{status:204});});
  const watchId = 'aaaaaaaa-0000-4000-8000-000000000001';
  for (const options of [{dfx:'capture'},{dfx:'../export',method:'POST'},{dfx:'watch',inbox:'watch'},
    {dfx:'watch',watchId:'../session'}]) {
    await assert.rejects(() => cloudRequest('/monitoring/watches',{watchId,csrf:'test',...options}));
  }
  assert.equal(calls.length,0);
  await cloudRequest('/monitoring/watches',{watchId,dfx:'capture',method:'POST',csrf:'test',body:{}});
  assert.equal(calls[0][0],`/cloud/api/monitoring/watches/${watchId}/protocols/drift-dfx/capture`);
  assert.equal(calls[0][1].body,'{}');
});
