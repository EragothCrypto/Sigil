import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fixturePool, load, storeTestAccounts} from '../p11/verify-watch-store.mjs';

const owner = '14000000-0000-4000-8000-000000000021';
const watch = '14000000-0000-4000-8000-000000000022';
const wallet = '11111111111111111111111111111111';
const origin = 'https://127.0.0.1:5187';
const path = `/monitoring/watches/${watch}/protocols/drift-dfx`;

export async function verifyDfxHttp(port, appPassword, sessionPassword, sql) {
  const appPool = fixturePool(port, appPassword, 'sigil_cloud_app');
  const sessionPool = fixturePool(port, sessionPassword, 'sigil_cloud_session');
  const express = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url))('express');
  const {createCloudWatchRouter, createCloudWatchStore, createCloudSessionStore, createCloudSessions, CLOUD_SESSION_COOKIE,
    createDfxStore, makeDfxReport} = load('watch-router','watch-store','session-store','session','../chains/solana/dfx-store','../chains/solana/dfx-report');
  const sessions = createCloudSessions(createCloudSessionStore((query, params) => sessionPool.query(query, params)));
  const web = express();
  let server;
  let release;
  let waitForScan;
  let slot = 475850000;
  let calls = 0;
  const dfx = createDfxStore(() => appPool.connect(), async (request, options) => {
    calls++;
    assert.deepEqual(request,{wallet,cluster:'mainnet-beta'});
    assert.equal(options.includeHistory,true);
    if (waitForScan) {
      await new Promise(resolve => {release = resolve; waitForScan();});
    }
    const accountSlot = ++slot;
    return makeDfxReport(request,{state:'current_position',
      evidence:{anchorSlot:accountSlot-2,deploymentReadSlot:accountSlot-1,accountSlot,deploymentSlot:451496928},
      position:{balanceRaw:'1000000',frozenRaw:'0',accountCount:1,decimals:6}}, {
      coverage:'partial',pagesRead:1,signaturesChecked:1,receiptsRead:1,next:null,gaps:['page_budget'],
      observed:[{signature:'2'.repeat(86),slot:accountSlot-1,invocation:'inner'}],
    });
  });
  const store = createCloudWatchStore(() => appPool.connect());
  web.use('/off',createCloudWatchRouter({origin,sessions,store}));
  web.use('/on',createCloudWatchRouter({origin,sessions,store,dfx}));
  try {
    sql(`INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES ('${owner}','https://p14.example.test','http-owner');
      INSERT INTO sigil_cloud.watches(id,account_id,chain,address,label,consent_version)
      VALUES ('${watch}','${owner}','solana:mainnet-beta','${wallet}','Synthetic DFX HTTP','cloud-watch-v1');`,
    'prepare local P14 HTTP watch');
    server = await new Promise((resolve,reject) => {
      const instance = web.listen(0,'127.0.0.1',()=>resolve(instance));
      instance.once('error',reject);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const as = async accountId => {
      const cookie = `${CLOUD_SESSION_COOKIE}=${(await sessions.issue(accountId,Date.now())).token}`;
      const session = await fetch(base+'/on/session',{headers:{cookie},signal:AbortSignal.timeout(6000)});
      assert.equal(session.status,200);
      const {csrfToken} = await session.json();
      return (suffix, method='GET', body, mount='/on') => fetch(base+mount+suffix,{
        method,signal:AbortSignal.timeout(6000),headers:{cookie,origin,'X-Sigil-Csrf':csrfToken,'Content-Type':'application/json'},
        body:body === undefined ? undefined : JSON.stringify(body),
      });
    };
    const tenant = await as(owner);
    const foreign = await as(storeTestAccounts[1]);
    assert.equal((await tenant(path,'GET',undefined,'/off')).status,404);
    assert.equal((await (await tenant('/monitoring','GET',undefined,'/off')).json()).protocolExposure,undefined);
    assert.equal((await foreign(path)).status,404);
    assert.equal((await foreign(path+'/capture','POST',{})).status,404);
    assert.equal((await tenant(path+'/capture','POST',{})).status,404);
    assert.equal(calls,0,'no RPC-shaped work without own consent');
    assert.equal((await tenant(path,'PATCH',{enabled:true,includeHistory:true})).status,204);
    const first = await tenant(path+'/capture','POST',{});
    assert.equal(first.status,200);
    assert.equal((await first.json()).stored,true);
    const latest = await tenant(path);
    assert.match(latest.headers.get('cache-control'),/no-store/);
    assert.deepEqual((await latest.json()).latest.history.map(({invocation})=>invocation),['inner']);
    const exported = await tenant(path+'/export','POST',{});
    assert.equal(exported.status,200);
    const archive = await exported.json();
    assert.equal(archive.items.length,1);
    assert.equal(Object.hasOwn(archive,'wallet'),false);
    assert.equal(Object.hasOwn(archive,'epoch'),false);

    const entered = new Promise(resolve => {waitForScan=resolve;});
    const pending = tenant(path+'/capture','POST',{}).then(value=>({value}),error=>({error}));
    try {
      await Promise.race([entered,pending.then(()=>{throw new Error('capture did not enter provider fixture');})]);
      assert.equal((await tenant(path+'/capture','POST',{})).status,429);
      assert.equal((await tenant(path,'PATCH',{enabled:false,includeHistory:false})).status,204);
      assert.equal((await tenant(path,'PATCH',{enabled:true,includeHistory:true})).status,204);
      release();
      const {value,error} = await pending;
      if (error) throw error;
      assert.equal(value.status,404);
      assert.equal((await (await tenant(path)).json()).latest,null);
      assert.equal(calls,2);
    } finally {release?.(); waitForScan=undefined; await pending;}
    console.log('P14 loopback HTTP: disabled route, tenant consent, private export and late scan refusal after opt-out/re-consent passed.');
  } finally {
    if (server) await new Promise(done=>server.close(done));
    await Promise.all([appPool.end(),sessionPool.end()]);
    sql(`DELETE FROM sigil_cloud.accounts WHERE id='${owner}';`, 'remove P14 HTTP fixture');
  }
}
