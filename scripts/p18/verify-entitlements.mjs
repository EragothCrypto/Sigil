import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {fixturePool,load} from '../p11/verify-watch-store.mjs';
import {loadWorkerModule} from '../p12/load-worker-module.mjs';

export async function verifyEntitlements(port,workerPassword,watchPassword,sessionPassword,sql) {
  const web=fixturePool(port,watchPassword,'sigil_cloud_app');
  const worker=fixturePool(port,workerPassword,'sigil_cloud_worker');
  const auth=fixturePool(port,sessionPassword,'sigil_cloud_session');
  const [first,second]=[randomUUID(),randomUUID()];
  const {createCloudWatchStore,createCloudWatchRouter,createCloudSessionStore,createCloudSessions,CLOUD_SESSION_COOKIE,createMonitoringHistory} =
    load('watch-store','watch-router','session-store','session','../jobs/monitoring-history');
  const {createWalletJobQueue,createSolanaWalletWorker,createLocalScanAdmission} = loadWorkerModule(`
    export * from './wallet-queue.ts';
    export * from './solana-worker.ts';
    export * from './local-scan-admission.ts';
  `);
  const store=createCloudWatchStore(()=>web.connect(),{localEntitlements:true});
  const query=(statement,params)=>worker.query(statement,params);
  const queue=createWalletJobQueue(query,{requireCadence:true});
  const reserve=createLocalScanAdmission(query);
  const wallet={chain:'solana:devnet',address:'11111111111111111111111111111111',label:'Synthetic fixture'};
  const evm=id=>({chain:'eip155:1',address:'0x'+id.toString(16).padStart(40,'0'),label:'Synthetic fixture'});
  const input=(...watches)=>({consent:{affirmed:true,version:store.consentVersion},watches});
  const tier=(account,value,expiry="interval '1 day'")=>sql(`BEGIN;
    SELECT pg_advisory_xact_lock(hashtextextended('${account}',1101));
    INSERT INTO sigil_cloud.local_entitlements VALUES ('${account}','${value}',clock_timestamp()+${expiry})
    ON CONFLICT (account_id) DO UPDATE SET tier=excluded.tier,expires_at=excluded.expires_at; COMMIT;`,'set test-only policy');
  const express=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url))('express');
  const app=express();
  const origin='https://127.0.0.1:9443';
  const sessions=createCloudSessions(createCloudSessionStore((...args)=>auth.query(...args)));
  app.use('/off',createCloudWatchRouter({origin,sessions,store:createCloudWatchStore(()=>web.connect())}));
  app.use(createCloudWatchRouter({origin,sessions,store,localEntitlements:true,monitoringHistory:createMonitoringHistory(()=>web.connect())}));
  let server;
  try {
    sql(`INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES
      ('${first}','https://issuer.example.test','${first}'),('${second}','https://issuer.example.test','${second}');`,'create synthetic P18 tenants');
    tier(first,'compact_test');
    await assert.rejects(()=>store.importSelected(second,input(evm(99))),{code:'entitlement_unavailable'});
    const initial=await store.importSelected(first,input(wallet,evm(1)));
    const watchId=initial.find(w=>w.chain===wallet.chain).id;
    const parallel=await Promise.allSettled([2,3].map(id=>store.importSelected(first,input(evm(id)))));
    assert.equal(parallel.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(parallel.find(r=>r.status==='rejected').reason.code,'watch_limit');
    assert.equal((await store.importSelected(first,input(wallet))).length,3);
    assert.equal((await store.entitlements(second)).state,'unavailable');
    await assert.rejects(()=>web.query('SELECT sigil_cloud.reserve_local_scan($1,1)',[watchId]),{code:'42501'});
    await assert.rejects(()=>worker.query('SELECT * FROM sigil_cloud.local_entitlements'),{code:'42501'});

    server=await new Promise((resolve,reject)=>{
      const server=app.listen(0,'127.0.0.1',()=>resolve(server));
      server.once('error',reject);
    });
    const request=(path,token)=>fetch(`http://127.0.0.1:${server.address().port}${path}`,{
      headers:token?{cookie:`${CLOUD_SESSION_COOKIE}=${token}`,origin}:{},
      signal:AbortSignal.timeout(7000),
    });
    const alice=(await sessions.issue(first,Date.now())).token;
    const bob=(await sessions.issue(second,Date.now())).token;
    assert.equal((await request('/entitlements')).status,401);
    assert.equal((await request('/off/entitlements',alice)).status,404);
    assert.equal((await (await request('/entitlements',bob)).json()).walletCount,0);
    assert.equal((await (await request('/entitlements',alice)).json()).walletLimit,3);

    tier(first,'expanded_test');
    assert.equal((await store.importSelected(first,input(evm(4)))).length,4);
    sql(`INSERT INTO sigil_cloud.staging_monitor_cohort(position,watch_id) VALUES (100,'${watchId}');
      UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true;
      UPDATE sigil_cloud.provider_budgets SET enabled=true;
      INSERT INTO sigil_cloud.wallet_jobs(watch_id) VALUES ('${watchId}')
      ON CONFLICT (watch_id) DO NOTHING;`,'enroll synthetic devnet watch');
    async function leaseNext() {
      sql(`UPDATE sigil_cloud.wallet_jobs SET state='queued',lease_until=NULL,due_at=clock_timestamp(),attempts=0 WHERE watch_id='${watchId}';`,
        'advance test queue');
      const lease=(await queue.claim(20)).find(job=>job.watchId===watchId);
      assert.ok(lease);
      return lease;
    }
    let providerCalls=0;
    const scan=createSolanaWalletWorker(queue,async()=>{
      providerCalls++;
      return {legacy:{slot:101,accounts:[]},token2022:{slot:102,accounts:[]}};
    },reserve);
    let lease=await leaseNext();
    assert.deepEqual((await Promise.all([scan(lease),scan(lease)])).sort(),['skipped','stored']);
    assert.equal(providerCalls,1);
    const snapshot=()=>sql(`SELECT row_to_json(s) FROM sigil_cloud.wallet_snapshots s WHERE watch_id='${watchId}'`,'read preserved snapshot');
    sql(`INSERT INTO sigil_cloud.delegate_threat_revisions(cluster,threat_id,sequence,state,old_scope,new_scope)
        VALUES ('devnet','p18-synthetic-match',1,'confirmed',ARRAY[]::text[],ARRAY['${wallet.address}']);
      INSERT INTO sigil_cloud.delegate_threat_heads VALUES ('devnet','p18-synthetic-match',1);
      INSERT INTO sigil_cloud.delegate_exposure_heads (watch_id,cluster,threat_id,revision,snapshot_fence,status)
        VALUES ('${watchId}','devnet','p18-synthetic-match',1,${lease.fence},'matched');
      INSERT INTO sigil_cloud.delegate_exposure_versions (watch_id,cluster,threat_id,version,revision,snapshot_fence,status,matches)
        VALUES ('${watchId}','devnet','p18-synthetic-match',1,1,${lease.fence},'matched','[]');`,'record synthetic previous finding');
    const historyPath='/monitoring/watches/'+watchId;
    const formerFinding=async()=>(await (await request(historyPath,alice)).json()).history[0];
    const known=await formerFinding();
    assert.equal(known.status,'matched');
    assert.equal((await request(historyPath,bob)).status,404);
    const before=snapshot();
    assert.ok(before);
    assert.equal(await scan(await leaseNext()),'deferred');
    assert.equal(providerCalls,1);

    sql(`UPDATE sigil_cloud.local_scan_starts SET started_at=clock_timestamp()-interval '25 hours' WHERE watch_id='${watchId}'`,
      'synthetic elapsed time');
    tier(first,'compact_test');
    assert.equal(await scan(await leaseNext()),'deferred');
    assert.equal(providerCalls,1);
    assert.equal(snapshot(),before);
    assert.deepEqual(await formerFinding(),known);
    assert.equal((await store.exportAccount(first)).watches.length,4);
    assert.equal((await (await request('/watches',alice)).json()).watches.length,4);
    await assert.rejects(()=>store.importSelected(first,input(evm(5))),{code:'watch_limit'});

    tier(first,'compact_test',"interval '-1 second'");
    assert.equal((await store.entitlements(first)).state,'expired');
    assert.equal(await scan(await leaseNext()),'deferred');
    assert.equal(await createSolanaWalletWorker(queue,async()=>{providerCalls++;throw new Error('must not dispatch');},
      async()=>{throw new Error('synthetic quota outage');})(await leaseNext()),'deferred');
    assert.equal(providerCalls,1);
    await assert.rejects(()=>store.importSelected(first,input(evm(6))),{code:'entitlement_unavailable'});
    assert.equal(snapshot(),before);
    assert.deepEqual(await formerFinding(),known);
    sql("REVOKE EXECUTE ON FUNCTION sigil_cloud.own_local_entitlements() FROM sigil_cloud_app",'simulate database policy failure');
    assert.equal((await request('/entitlements',alice)).status,503);
    assert.deepEqual(await formerFinding(),known);
    assert.equal((await store.exportAccount(first)).watches.length,4);
    assert.equal(await store.remove(first,watchId),true);
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.local_scan_starts WHERE watch_id='${watchId}'`,'verify opt-out cleanup'),'0');
    console.log('P18 local entitlements: tenant HTTP/DB isolation, import and worker races, cooldown, downgrade, expiry, outage, evidence preservation and opt-out passed.');
  } finally {
    if(server) await new Promise(resolve=>server.close(resolve));
    await Promise.all([auth.end(),worker.end(),web.end()]);
  }
}
