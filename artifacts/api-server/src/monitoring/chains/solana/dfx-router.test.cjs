const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');
const express = require('express');

function load() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/dfx-router.ts`],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false});
  const module = {exports: {}};
  new Function('module','require',bundle.text)(module,require);
  return module.exports;
}
const origin = 'https://127.0.0.1:5194';
const path = '/monitor/v2/solana/protocols/drift-dfx/check';
const wallet = '11111111111111111111111111111111';
const input = {wallet,cluster:'mainnet-beta',includeHistory:false};

test('local DFX endpoint rejects malformed and cross-origin input without dispatch and never sets a cacheable result', async () => {
  const {createLocalDfxRouter} = load();
  const calls = [];
  const scan = async (request, options) => {
    calls.push({request,includeHistory:options.includeHistory});
    return {status:'no_match'};
  };
  assert.throws(() => createLocalDfxRouter('https://sigil.example', scan), /local_dfx_boundary/);
  const app = express();
  app.use(createLocalDfxRouter(origin, scan));
  const server = await new Promise((resolve,reject) => {
    const listener = app.listen(0,'127.0.0.1',()=>resolve(listener));
    listener.once('error',reject);
  });
  try {
    const request = (body, sentOrigin = origin) => fetch(`http://127.0.0.1:${server.address().port}${path}`,{
      method:'POST',headers:{'Content-Type':'application/json',Origin:sentOrigin},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000),
    });
    assert.equal((await request(input, 'https://not-local.example')).status,403);
    for(const bad of [{...input,rpcUrl:'https://not-local.example'}, {...input,includeHistory:'true'}, {...input,cluster:'invalid'}]) {
      assert.equal((await request(bad)).status,400);
    }
    assert.equal(calls.length,0);
    const response = await request(input);
    assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.deepEqual(await response.json(),{status:'no_match'});
    assert.deepEqual(calls,[{request:{wallet,cluster:'mainnet-beta'},includeHistory:false}]);
  } finally {
    await new Promise((resolve,reject)=>server.close(error=>error ? reject(error) : resolve()));
  }
});
