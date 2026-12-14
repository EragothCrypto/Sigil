import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fixturePool, load } from '../p11/verify-watch-store.mjs';

export async function verifyEvmStore(port, workerPassword, appPassword, sessionPassword, erasePassword, sql) {
  const worker=fixturePool(port,workerPassword,'sigil_cloud_worker');
  const app=fixturePool(port,appPassword,'sigil_cloud_app');
  const sessionPool=fixturePool(port,sessionPassword,'sigil_cloud_session');
  const erasePool=fixturePool(port,erasePassword,'sigil_cloud_erase');
  const [owner,foreign]=[randomUUID(),randomUUID()];
  let server;
  try {
    sql(`INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES
      ('${owner}','https://issuer.example.test','p15-owner'),('${foreign}','https://issuer.example.test','p15-foreign')`,
      'create isolated synthetic EVM tenants');
    const {createLocalEvmWorker,createCloudWatchStore,createMonitoringStatus,createMonitoringExport,
      createCloudWatchRouter,createCloudSessionStore,createCloudSessions,CLOUD_SESSION_COOKIE,createEvmWatchRead,createCloudAccountEraser}=
      load('../jobs/evm-worker','watch-store','../jobs/monitoring-status','../jobs/monitoring-export',
        'watch-router','session-store','session','../jobs/evm-watch-read','account-erasure');
    const store=createCloudWatchStore(()=>app.connect());
    const status=createMonitoringStatus(()=>app.connect(),'paused',{evmPilot:true});
    const archive=createMonitoringExport(()=>app.connect());
    const wallet='0x'+'7'.repeat(40);
    const enroll=async account=>(await store.importSelected(account,{consent:{affirmed:true,version:store.consentVersion},
      watches:[{chain:'eip155:1',address:wallet,label:'Synthetic P15 watch'}]})).find(w=>w.address===wallet);
    const watch=await enroll(owner);
    assert.ok(watch);
    const express=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url))('express');
    const web=express(),origin='https://127.0.0.1:5187';
    const sessions=createCloudSessions(createCloudSessionStore((query,params)=>sessionPool.query(query,params)));
    const evm=createEvmWatchRead(()=>app.connect());
    web.use('/off',createCloudWatchRouter({origin,sessions,store}));
    const eraseAccount=createCloudAccountEraser(()=>erasePool.connect());
    web.use('/on',createCloudWatchRouter({origin,sessions,store,monitoringStatus:status,evm,eraseAccount}));
    assert.throws(()=>createCloudWatchRouter({origin:'https://example.test',sessions,store,evm}),/invalid_evm_staging_origin/);
    server=await new Promise((resolve,reject)=>{
      const instance=web.listen(0,'127.0.0.1',()=>resolve(instance));
      instance.once('error',reject);
    });
    const base='http://127.0.0.1:'+server.address().port;
    const cookie=async id=>CLOUD_SESSION_COOKIE+'='+(await sessions.issue(id,Date.now())).token;
    const ownerCookie=await cookie(owner), foreignCookie=await cookie(foreign);
    const path='/monitoring/watches/'+watch.id+'/evm-permissions';
    const get=(route,token=ownerCookie,requestOrigin=origin)=>fetch(base+route,
      {headers:{cookie:token,origin:requestOrigin},signal:AbortSignal.timeout(6000)});
    assert.equal((await get('/off'+path)).status,404);
    assert.equal((await (await get('/off/monitoring')).json()).evmPermissions,undefined);
    assert.equal((await (await get('/on/monitoring')).json()).evmPermissions,'local_staging_v1');
    assert.equal((await get('/on'+path,foreignCookie)).status,404);
    assert.equal((await get('/on'+path,'')).status,401);
    assert.equal((await get('/on'+path,ownerCookie,'https://example.test')).status,403);
    assert.equal((await (await get('/on'+path)).json()).latest,null);
    assert.equal((await status(owner)).watches.find(w=>w.watchId===watch.id).state,'paused');
    assert.equal((await status(foreign)).watches.some(w=>w.watchId===watch.id),false);
    const hash='0x'+'a'.repeat(64), number=7654321;
    const header={hash,number:'0x'+number.toString(16),timestamp:'0x'+Math.floor(Date.now()/1000).toString(16)};
    const nextHeader={...header,hash:'0x'+'c'.repeat(64),number:'0x'+(number+5).toString(16)};
    let activeHeader=header;
    const logWindows=[];
    const query=(statement,params)=>worker.query(statement,params?.map(String));
    let remote=0;
    const {queue,run}=createLocalEvmWorker(query,async (url,init)=>{
      remote++;
      assert.equal(url,'https://ethereum.publicnode.com');
      const {id,method,params}=JSON.parse(init.body);
      if (method==='eth_getLogs') logWindows.push([params[0].fromBlock,params[0].toBlock]);
      const selected=params[0]===header.number?header:activeHeader;
      const response={eth_chainId:'0x1',eth_getBlockByNumber:selected,eth_getLogs:[],eth_getCode:'0x'};
      assert.ok(Object.hasOwn(response,method),'offline fixture forbids arbitrary RPC');
      return Response.json({jsonrpc:'2.0',id,result:response[method]});
    });
    assert.equal(await queue.enqueue(watch.id),false,'paused, unapproved cohort');
    sql(`INSERT INTO sigil_cloud.staging_monitor_cohort(position,watch_id) VALUES (100,'${watch.id}');`,
      'enroll fixed synthetic P15 cohort');
    assert.equal(await queue.enqueue(watch.id),false,'cohort membership does not override pause');
    sql("UPDATE sigil_cloud.provider_budgets SET enabled=true WHERE profile='evm-staging'",'enable synthetic EVM worker');
    assert.equal(await queue.enqueue(watch.id),true);
    const [lease]=await queue.claim(1);
    const {rows:[solana]}=await worker.query('SELECT count(*)::int AS count FROM sigil_cloud.authorized_solana_watch($1,$2)',
      [lease.watchId,lease.fence]);
    assert.equal(solana.count,0,'Solana acquisition cannot see an EVM address');
    assert.equal(await run(lease),'stored');
    assert.ok(remote>0);
    const report=await archive(owner,watch.id,['snapshots','','','']);
    assert.equal(report.latest.legacySlot,null);
    assert.equal(report.latest.evidence.anchor.hash,hash);
    assert.equal(report.latest.evidence.tracking.checkpoint.blockNumber,String(number));
    assert.equal(report.latest.evidence.status,'partial');
    const reply=await get('/on'+path);
    assert.match(reply.headers.get('cache-control'),/no-store/);
    const view=await reply.json();
    assert.equal(view.state,'degraded');
    assert.equal(view.fresh,true);
    assert.equal(view.latest.anchor.hash,hash);
    assert.equal(Object.hasOwn(view.latest,'tracking'),false);
    assert.equal(Object.hasOwn(view.latest,'proxyBaseline'),false);
    assert.equal((await status(owner)).watches.find(w=>w.watchId===watch.id).state,'degraded');
    assert.equal(await archive(foreign,watch.id,['snapshots','','','']),null);
    await assert.rejects(()=>app.query('SELECT evidence FROM sigil_cloud.wallet_snapshots'),{code:'42501'});
    assert.equal(await queue.schedule(watch.id,'1'),true);
    const [second]=await queue.claim(1);
    const evidence={wallet,...report.latest.evidence};
    assert.equal(await queue.publishEvmSnapshot(lease,evidence),false,'old fence cannot publish');
    assert.equal(await queue.publishEvmSnapshot(second,{...evidence,anchor:{...evidence.anchor,hash:'0x'+'b'.repeat(64)}}),false);
    assert.equal(await queue.publishEvmSnapshot(second,{...evidence,anchor:{...evidence.anchor,number:String(number-1)}}),false);
    activeHeader=nextHeader;
    logWindows.length=0;
    assert.equal(await run(second),'stored');
    assert.deepEqual(logWindows,[['0x'+(number+1).toString(16),nextHeader.number]]);
    assert.equal((await archive(owner,watch.id,['snapshots','','',''])).latest.evidence.anchor.hash,nextHeader.hash);
    sql(`UPDATE sigil_cloud.wallet_snapshots SET captured_at=clock_timestamp()-interval '5 minutes' WHERE watch_id='${watch.id}'`,
      'age only the isolated EVM snapshot');
    assert.equal((await (await get('/on'+path)).json()).fresh,false);
    assert.equal(await queue.schedule(watch.id,'2'),true);
    const [third]=await queue.claim(1);
    assert.equal(await store.remove(owner,watch.id),true);
    assert.equal(await queue.publishEvmSnapshot(third,evidence),false,'opt-out invalidates an in-flight publish');
    assert.equal(await archive(owner,watch.id,['snapshots','','','']),null);
    assert.equal((await get('/on'+path)).status,404);
    const {rows:[counts]}=await worker.query(`SELECT
      (SELECT count(*)::int FROM sigil_cloud.wallet_snapshots WHERE watch_id=$1) AS snapshots,
      (SELECT count(*)::int FROM sigil_cloud.wallet_snapshot_revisions WHERE watch_id=$1) AS revisions`,[watch.id]);
    assert.deepEqual(counts,{snapshots:0,revisions:0});
    const again=await enroll(owner), other=await enroll(foreign);
    assert.notEqual(again.id,watch.id);
    sql(`INSERT INTO sigil_cloud.staging_monitor_cohort(position,watch_id) VALUES (99,'${other.id}'),(100,'${again.id}');
      UPDATE sigil_cloud.provider_budgets SET units=0 WHERE profile='evm-staging';`,'reenroll two isolated EVM tenants for erasure');
    assert.equal(await queue.enqueue(again.id),true);
    assert.equal(await queue.enqueue(other.id),true);
    const leases=await queue.claim(2);
    for (const job of leases) assert.equal(await run(job),'stored');
    assert.ok((await archive(owner,again.id,['snapshots','','',''])).latest);
    assert.ok((await archive(foreign,other.id,['snapshots','','',''])).latest);
    assert.equal(await queue.schedule(again.id,'1'),true);
    const [inFlight]=await queue.claim(1);
    const anotherOwnerCookie=await cookie(owner);
    const {csrfToken}=await (await get('/on/session')).json();
    const erased=await fetch(base+'/on/account/erase',{method:'POST',
      headers:{cookie:ownerCookie,origin,'X-Sigil-Csrf':csrfToken,'Content-Type':'application/json'},
      body:JSON.stringify({confirmation:'erase-cloud-account-v1'}),signal:AbortSignal.timeout(6000)});
    assert.equal(erased.status,204);
    assert.equal((await get('/on/session',anotherOwnerCookie)).status,401);
    assert.equal(await queue.publishEvmSnapshot(inFlight,evidence),false,'account erasure fences outstanding lease');
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.wallet_snapshot_revisions WHERE watch_id='${again.id}'`,
      'verify erased EVM revisions are gone'),'0');
    assert.ok((await archive(foreign,other.id,['snapshots','','',''])).latest,'other tenant snapshot survives');
    assert.equal(await store.remove(foreign,other.id),true);
    sql("UPDATE sigil_cloud.provider_budgets SET enabled=false WHERE profile='evm-staging'",'pause synthetic EVM worker');
    console.log('P15 PostgreSQL + HTTP: opt-in, continuation, read/export, reorg fencing, opt-out and account erasure passed.');
  } finally {
    if (server) {server.closeAllConnections();await new Promise(done=>server.close(done));}
    await Promise.all([worker.end(),app.end(),sessionPool.end(),erasePool.end()]);
  }
}
