import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {fixturePool,load} from '../p11/verify-watch-store.mjs';
import {verifyLoadedRestore} from './verify-restore.mjs';

const database='sigil_p20_load';
const wallets=1000;
const tenants=20;
const perTenant=wallets/tenants;
const legacy='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const requireApi=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url));
const decoder=requireApi('@solana/kit').getAddressDecoder();
function address(index) {
  const bytes=Buffer.alloc(32);
  bytes.writeUInt32BE(index,28);
  return decoder.decode(bytes);
}
const endpoint='https://p20-fixture.example.test/rpc';
const delegate=address(50_002);
const cohort=Array.from({length:wallets},(_,n)=>address(n+10_000));
const addressSet=new Set(cohort);
const activeAccount='d2000000-0000-4000-8000-000000000001';
const erasedAccount='d2000000-0000-4000-8000-000000000002';
const unrelatedAccount='d2000000-0000-4000-8000-000000000003';

async function loseWorker(port,password) {
  const child=fork(fileURLToPath(new URL('./claim-worker.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc']});
  const exit=once(child,'exit');
  const controller=new AbortController();
  const message=once(child,'message',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
  try {
    child.send({port,password});
    const [lease]=await Promise.race([message,exit.then(()=>{throw new Error('P20 child exited before claiming');})]);
    assert.match(lease.watchId,uuid);
    assert.equal(lease.fence,'1');
    assert.equal(child.kill(),true);
    const [code,signal]=await exit;
    assert.ok(signal||code!==0);
    return lease;
  } finally {
    controller.abort();
    if(child.exitCode===null&&child.signalCode===null) child.kill();
    await exit;
  }
}

export async function verifyLoad({port,workerPassword,loginPassword,erasePassword,rulePassword,sql,exec}) {
  const source=(statement,stage)=>sql(statement,stage,database);
  const pilotLimit=()=>sql(`SELECT pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conrelid='sigil_cloud.staging_monitor_cohort'::regclass AND conname='staging_monitor_cohort_position_check'`,'verify original pilot limit');
  const original=pilotLimit();
  assert.match(original,/"?position"? <= 100\)/);
  exec(['createdb','-U','postgres','-T','sigil_p11_staging',database],'clone dedicated P20 source');
  const pool=fixturePool(port,workerPassword,'sigil_cloud_worker',database);
  const app=fixturePool(port,loginPassword,'sigil_cloud_app',database);
  const erase=fixturePool(port,erasePassword,'sigil_cloud_erase',database);
  const rules=fixturePool(port,rulePassword,'sigil_cloud_rule_writer',database);
  try {
    source(`ALTER TABLE sigil_cloud.staging_monitor_cohort DROP CONSTRAINT staging_monitor_cohort_position_check,
      ADD CONSTRAINT p20_fixture_only CHECK (position BETWEEN 1 AND 1000);
      INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject)
      SELECT ('d2000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
        'https://p20-fixture.example.test', 'fixture-' || n FROM generate_series(1,${tenants}) n;
      WITH inserted AS (
        INSERT INTO sigil_cloud.watches(account_id,chain,address,label,consent_version)
        SELECT ('d2000000-0000-4000-8000-' || lpad(((idx-1)/${perTenant}+1)::text,12,'0'))::uuid,
          'solana:devnet',wallet,'P20 synthetic ' || idx,'cloud-watch-v1'
        FROM unnest(ARRAY[${cohort.map(wallet=>`'${wallet}'`).join(',')}]) WITH ORDINALITY AS fixture(wallet,idx)
        RETURNING id,label
      ) INSERT INTO sigil_cloud.staging_monitor_cohort(position,watch_id)
        SELECT split_part(label,' ',3)::integer,id FROM inserted;`,'seed 1000 watches in the disposable clone');
    const watchId=n=>source(`SELECT watch_id FROM sigil_cloud.staging_monitor_cohort WHERE position=${n}`,'select fixture identity');
    const matchId=watchId(1), removeId=watchId(2), eraseWatch=watchId(perTenant+1), survivorId=watchId(2*perTenant+1);
    const continuingId=watchId(3*perTenant+1);
    for (const id of [matchId,removeId,eraseWatch,survivorId,continuingId]) assert.match(id,uuid);
    const {createStagingCadence,createWalletJobQueue,createProviderBudget,createBudgetedSolanaReader,
      createSolanaWalletWorker,createDevnetPilotTransport,createMonitoringStatus,createMonitoringHistory,
      createThreatFanout,createDurableThreatDispatch,createCloudWatchStore,createCloudAccountEraser}=load(
      '../jobs/staging-cadence','../jobs/wallet-queue','../jobs/provider-budget','../jobs/solana-worker',
      '../jobs/devnet-pilot-transport','../jobs/monitoring-status','../jobs/monitoring-history',
      '../jobs/threat-fanout','../jobs/durable-threat-dispatch','watch-store','account-erasure');
    const query=(statement,params)=>pool.query(statement,params);
    const queue=createWalletJobQueue(query,{requireCadence:true});
    const budget=createProviderBudget(query);
    const clock=Date.now();
    const tick=createStagingCadence(()=>pool.connect(),()=>clock);
    const nextTick=createStagingCadence(()=>pool.connect(),()=>clock+86_400_000);
    const status=createMonitoringStatus(()=>app.connect(),'synthetic_pilot');
    const history=createMonitoringHistory(()=>app.connect());
    const store=createCloudWatchStore(()=>app.connect());
    const eraser=createCloudAccountEraser(()=>erase.connect());
    const backlog=()=>JSON.parse(source(`SELECT jsonb_build_object('ready',count(*) FILTER(WHERE state='queued' AND due_at<=clock_timestamp()),
      'delayed',count(*) FILTER(WHERE state='queued' AND due_at>clock_timestamp()),'leased',count(*) FILTER(WHERE state='leased'),
      'done',count(*) FILTER(WHERE state='done'),'dead',count(*) FILTER(WHERE state='dead')) FROM sigil_cloud.wallet_jobs`,'measure backlog'));
    const prioritize=id=>source(`UPDATE sigil_cloud.wallet_jobs SET due_at=clock_timestamp()-interval '1 hour' WHERE watch_id='${id}'`,'advance synthetic due clock');
    const snapshot=id=>source(`SELECT row_to_json(s) FROM sigil_cloud.wallet_snapshots s WHERE watch_id='${id}'`,'read fixture snapshot');
    let slot=500, limit=false, hits429=0, calls=0;
    const transport=createDevnetPilotTransport({origin:new URL(endpoint).origin,endpoint},async(url,init)=>{
      assert.equal(url,endpoint);
      const {id,method,params}=JSON.parse(init.body);
      calls++;
      if (limit) {limit=false;hits429++;return new Response(null,{status:429});}
      if (method==='getGenesisHash') return Response.json({jsonrpc:'2.0',id,result:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'});
      assert.equal(method,'getTokenAccountsByOwner');
      assert.ok(addressSet.has(params[0]));
      assert.equal(params[2].commitment,'finalized');
      const value=[];
      if(params[0]===cohort[0]&&params[1].programId===legacy&&slot===500) {
        const token=Buffer.alloc(165);
        token.writeUInt32BE(50_001,28);
        token.writeUInt32BE(10_000,60);
        token.writeBigUInt64LE(500n,64);
        token.writeUInt32LE(1,72);
        token.writeUInt32BE(50_002,104);
        token[108]=1;
        token.writeBigUInt64LE(250n,121);
        value.push({pubkey:address(50_003),account:{owner:legacy,executable:false,data:[token.toString('base64'),'base64']}});
      }
      return Response.json({jsonrpc:'2.0',id,result:{context:{slot},value}});
    });
    const workers=[1,2].map(()=>createSolanaWalletWorker(queue,createBudgetedSolanaReader(budget,transport)));
    const points={};
    assert.equal(await tick(),0);
    source(`UPDATE sigil_cloud.provider_budgets SET enabled=true,unit_cap=300;
      UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true;`,'enable disposable fixture only');
    const startedAt=source('SELECT clock_timestamp()','start queue measurement');
    const [left,right]=await Promise.all([tick(),tick()]);
    assert.equal(left+right,wallets);
    points.initial=backlog();
    assert.equal(points.initial.ready,wallets);
    const lost=await loseWorker(port,workerPassword);
    points.afterWorkerLoss=backlog();
    assert.equal(points.afterWorkerLoss.leased,1);
    source('UPDATE sigil_cloud.staging_monitor_cadence SET enabled=false','pause with pending and leased work');
    assert.deepEqual(await queue.claim(5),[]);
    assert.equal(await queue.authorizedSolanaTarget(lost),null);
    assert.equal(await queue.publishSolanaSnapshot(lost,{legacySlot:500,token2022Slot:500,
      evidence:{version:'solana-ordinary-delegates-v1',delegates:[]}}),false);
    assert.equal(calls,0);
    source(`UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true;
      UPDATE sigil_cloud.wallet_jobs SET lease_until=clock_timestamp()-interval '1 hour' WHERE watch_id='${lost.watchId}';`,
    'resume and advance only the abandoned fixture lease');
    const [abandoned]=await queue.claim(1);
    assert.equal(abandoned.watchId,lost.watchId);
    assert.equal(abandoned.fence,'2');
    limit=true;
    assert.equal(await workers[0](abandoned),'deferred');
    assert.equal(hits429,1);
    const [during429]=await queue.claim(1);
    assert.ok(during429);
    assert.equal(await workers[1](during429),'deferred');
    assert.equal(calls,1,'provider cooldown must block a second dispatch');
    points.cooldown=backlog();
    assert.equal(points.cooldown.delayed,2);
    assert.equal(source(`SELECT attempts FROM sigil_cloud.wallet_jobs WHERE watch_id='${abandoned.watchId}'`,
      'check retry-neutral throttle'),'1');
    assert.equal((await status(activeAccount)).health.sources.find(s=>s.cluster==='devnet').state,'degraded');
    const failedUnits=Number(source('SELECT units FROM sigil_cloud.provider_budgets','measure failed-window debit'));
    assert.equal(failedUnits,3);
    source(`UPDATE sigil_cloud.provider_budgets SET blocked_until=clock_timestamp()-interval '1 second';
      UPDATE sigil_cloud.wallet_jobs SET due_at=clock_timestamp()
        WHERE last_error='provider_deferred';`,'advance synthetic cooldown');

    await drain({pool,queue,workers,source,points,wallets,startedAt,failedUnits,calls:()=>calls});
    assert.equal(JSON.parse(snapshot(lost.watchId)).fence,3);
    assert.equal(await queue.authorizedSolanaTarget(lost),null,'abandoned fence stays invalid after worker recovery');
    const dispatch=createDurableThreatDispatch(()=>pool.connect());
    const publisher=createThreatFanout(()=>rules.connect(),query);
    assert.equal(await publisher.accept({id:'p20-synthetic-rule',cluster:'devnet',sequence:'1',state:'confirmed',delegates:[delegate]}),true);
    await dispatch.fanoutPage('p20-synthetic-rule','devnet','1',20);
    for(let page=0;page<=wallets/20;page++) {
      if(!(await dispatch.drainSnapshot(20)).processed) break;
      assert.ok(page<wallets/20,'unexpected duplicate snapshot work');
    }
    await dispatch.consume(20);
    const initial=await history(activeAccount,matchId);
    assert.equal(initial.current[0]?.status,'matched');
    assert.equal(initial.history[0]?.status,'matched');
    assert.equal(source('SELECT count(*) FROM sigil_cloud.delegate_exposure_outbox','count unique initial finding'),'1');

    assert.equal(await nextTick(),wallets);
    source("UPDATE sigil_cloud.provider_budgets SET window_start=clock_timestamp()-interval '61 seconds'",'advance synthetic provider capacity');
    prioritize(matchId);
    const [stale]=await queue.claim(1);
    assert.equal(stale.watchId,matchId);
    const beforeStale=snapshot(matchId);
    slot=499;
    assert.equal(await workers[0](stale),'retry');
    assert.equal(snapshot(matchId),beforeStale,'regressing slot must not publish the empty read');
    assert.equal((await status(activeAccount)).health.sources.find(s=>s.cluster==='devnet').state,'degraded');
    source(`UPDATE sigil_cloud.wallet_snapshots SET captured_at=clock_timestamp()-interval '3 minutes' WHERE watch_id='${matchId}'`,
      'advance recorded evidence age');
    const aged=await history(activeAccount,matchId);
    assert.equal(aged.snapshot.fresh,false);
    assert.equal(aged.current[0].state,'needs_recheck');
    assert.equal(aged.current[0].status,null);
    assert.equal(aged.history[0].status,'matched');
    assert.equal(source('SELECT count(*) FROM sigil_cloud.delegate_exposure_outbox','stale source produced no new finding'),'1');
    slot=501;
    prioritize(removeId);
    const [pendingRemove]=await queue.claim(1);
    assert.equal(pendingRemove.watchId,removeId);
    prioritize(eraseWatch);
    const [pendingErase]=await queue.claim(1);
    assert.equal(pendingErase.watchId,eraseWatch);
    prioritize(continuingId);
    const [continuing]=await queue.claim(1);
    assert.equal(continuing.watchId,continuingId);
    points.beforeBackup=backlog();
    await verifyLoadedRestore({source,sql,exec,database,activeAccount,erasedAccount,unrelatedAccount,removeId,eraseWatch,survivorId,
      store,eraser,queue,pendingRemove,pendingErase,wallets,perTenant,continueWork:()=>workers[1](continuing)});
    assert.equal(pilotLimit(),original);
    console.log(JSON.stringify({kind:'p20_local_load_passed',wallets,tenants,points,finalTransportCalls:calls,hits429}));
  } finally {await Promise.all([pool.end(),app.end(),erase.end(),rules.end()]);}
}

async function drain({pool,queue,workers,source,points,wallets,startedAt,failedUnits,calls}) {
  const client=await pool.connect();
  let plan;
  try {
    await client.query('BEGIN');
    const {createWalletJobQueue}=load('../jobs/wallet-queue');
    await createWalletJobQueue(async(statement,params)=>{
      const {rows}=await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+statement,params);
      [plan]=rows[0]['QUERY PLAN'];
      return {rows:[]};
    },{requireCadence:true}).claim(5);
  } finally {try {await client.query('ROLLBACK');} finally {client.release();}}
  assert.ok(Number.isFinite(plan['Execution Time']));
  const nodes=root=>[root,...(root.Plans??[]).flatMap(nodes)];
  const planNodes=nodes(plan.Plan);
  assert.ok(planNodes.some(node=>node['Node Type']==='LockRows'));
  points.claimPlan={ms:plan['Execution Time'],hits:plan.Plan['Shared Hit Blocks'],reads:plan.Plan['Shared Read Blocks'],
    paths:[...new Set(planNodes.filter(x=>x['Relation Name']==='wallet_jobs').map(x=>x['Index Name']??x['Node Type']))]};
  assert.equal(source("SELECT count(*) FROM sigil_cloud.wallet_jobs WHERE state='leased'",'confirm claim plan rolled back'),'0');

  const begin=performance.now();
  const windows=[];
  const remaining=[];
  for(let n=0;n<wallets/100;n++) {
    source("UPDATE sigil_cloud.provider_budgets SET window_start=clock_timestamp()-interval '61 seconds'",'advance synthetic minute window');
    for(let b=0;b<10;b++) {
      const batches=await Promise.all(workers.map(()=>queue.claim(5)));
      const claimed=batches.flat();
      assert.equal(claimed.length,10);
      assert.equal(new Set(claimed.map(job=>job.watchId)).size,10);
      const results=await Promise.all(batches.flatMap((batch,i)=>batch.map(workers[i])));
      assert.ok(results.every(result=>result==='stored'),JSON.stringify(results));
    }
    windows.push(Number(source('SELECT units FROM sigil_cloud.provider_budgets','record actual budget debit')));
    remaining.push(Number(source("SELECT count(*) FROM sigil_cloud.wallet_jobs WHERE state='queued'",'sample backlog')));
  }
  assert.deepEqual(windows,Array(wallets/100).fill(300));
  assert.deepEqual(remaining,windows.map((_,i)=>wallets-(i+1)*100));
  assert.equal(calls(),wallets*3+1);
  assert.deepEqual(await queue.claim(1),[]);
  assert.equal(source(`SELECT count(*) FROM sigil_cloud.wallet_snapshots`,'verify all wallets have a snapshot'),String(wallets));
  assert.equal(source(`SELECT count(*) FROM sigil_cloud.wallet_snapshot_revisions`,'verify one publication per wallet'),String(wallets));
  assert.equal(source(`SELECT count(*) FROM sigil_cloud.wallet_jobs WHERE state='done'`,'verify zero unfinished jobs'),String(wallets));
  // Compare to pre-enqueue DB time so deferred jobs cannot improve their latency by resetting due_at.
  assert.ok(Number.isFinite(Date.parse(startedAt)));
  const {rows:[latency]}=await pool.query(`WITH samples AS (
    SELECT extract(epoch FROM captured_at-$1::timestamptz)*1000 ms FROM sigil_cloud.wallet_snapshots
  ) SELECT round(percentile_cont(.50) WITHIN GROUP (ORDER BY ms)) p50,
    round(percentile_cont(.95) WITHIN GROUP (ORDER BY ms)) p95,round(max(ms)) max FROM samples`,[startedAt]);
  const [p50,p95,max]=[latency.p50,latency.p95,latency.max].map(Number);
  assert.ok(p50>=0&&p95>=p50&&max>=p95);
  points.drain={ms:Math.round(performance.now()-begin),p50,p95,max,units:windows.reduce((sum,n)=>sum+n,failedUnits),
    calls:calls(),remaining};
  console.log(JSON.stringify({kind:'p20_queue_baseline',drain:points.drain,claimPlan:points.claimPlan}));
}
