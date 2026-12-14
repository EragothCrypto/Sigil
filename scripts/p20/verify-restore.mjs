import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const archive='/tmp/sigil-p20-synthetic.dump';
const target='sigil_p11_restored';
const replay=readFileSync(new URL('../p11/restore-replay.sql',import.meta.url),'utf8');
const reset=readFileSync(new URL('../p12/monitor-restore-reset.sql',import.meta.url),'utf8');
const sha=text=>createHash('sha256').update(text).digest('hex');
const roles="'sigil_cloud_app','sigil_cloud_session','sigil_cloud_identity','sigil_cloud_erase','sigil_cloud_cleanup','sigil_cloud_worker','sigil_cloud_rule_writer','sigil_cloud_acquisition','sigil_cloud_status_reader','sigil_cloud_retention_owner'";

export async function verifyLoadedRestore({
  source,sql,exec,database,activeAccount,erasedAccount,unrelatedAccount,removeId,eraseWatch,survivorId,
  store,eraser,queue,pendingRemove,pendingErase,wallets,perTenant,continueWork,
}) {
  assert.equal(database,'sigil_p20_load');
  const rsql=(statement,stage)=>sql(statement,stage,target);
  const tenantDigest=id=>`SELECT md5(string_agg(w::text, '|' ORDER BY w.id)) FROM sigil_cloud.watches w WHERE account_id='${id}'`;
  const snapshotDigest=id=>`SELECT md5(string_agg(s::text, '|' ORDER BY s.watch_id))
    FROM sigil_cloud.wallet_snapshots s JOIN sigil_cloud.watches w ON w.id=s.watch_id WHERE w.account_id='${id}'`;
  const keptBefore=source(tenantDigest(unrelatedAccount),'hash unaffected watch data');
  const evidenceBefore=source(snapshotDigest(unrelatedAccount),'hash unaffected snapshot data');
  assert.match(keptBefore,/^[0-9a-f]{32}$/);
  assert.match(evidenceBefore,/^[0-9a-f]{32}$/);
  const liveWork=source("SELECT count(*) FROM sigil_cloud.wallet_jobs WHERE state IN ('queued','leased')",'confirm captured workload');
  assert.equal(liveWork,String(wallets));
  exec(['pg_dump','-U','postgres','-d',database,'--format=custom','--file='+archive],'capture native backup with pending workload');
  const other=await store.list(unrelatedAccount);
  assert.equal(other.length,perTenant);
  assert.equal(await store.remove(unrelatedAccount,removeId),false,'foreign opt-out must not create a marker');
  const unrelatedRead=store.list(unrelatedAccount);
  const deleteUnderLoad=await Promise.all([store.remove(activeAccount,removeId),eraser(erasedAccount),unrelatedRead,continueWork()]);
  assert.equal(deleteUnderLoad[0],true);
  assert.equal(deleteUnderLoad[2].length,perTenant);
  assert.equal(deleteUnderLoad[3],'stored','another tenant must be able to publish during deletion');
  for(const lease of [pendingRemove,pendingErase]) {
    assert.equal(await queue.authorizedSolanaTarget(lease),null);
    assert.equal(await queue.publishSolanaSnapshot(lease,{legacySlot:501,token2022Slot:501,
      evidence:{version:'solana-ordinary-delegates-v1',delegates:[]}}),false);
  }
  assert.equal((await store.list(activeAccount)).length,perTenant-1);
  await assert.rejects(()=>store.list(erasedAccount),{code:'account_unavailable'});
  assert.equal(source(tenantDigest(unrelatedAccount),'check source tenant retention'),keptBefore);
  assert.equal(source(snapshotDigest(unrelatedAccount),'check source evidence retention'),evidenceBefore);
  const raw=source(`SELECT jsonb_build_object('version',1,
    'accounts',(SELECT jsonb_agg(a) FROM sigil_cloud.account_erasures a WHERE account_id='${erasedAccount}'),
    'watches',(SELECT jsonb_agg(w) FROM sigil_cloud.watch_removals w WHERE watch_id='${removeId}'))`,'capture independent recovery manifest');
  const {accounts,watches}=JSON.parse(raw);
  assert.deepEqual(accounts.map(row=>row.account_id),[erasedAccount]);
  assert.deepEqual(watches.map(row=>[row.watch_id,row.account_id]),[[removeId,activeAccount]]);
  const digest=sha(raw);

  exec(['createdb','-U','postgres','-T','template0',target],'create offline fresh target');
  rsql(`REVOKE CONNECT ON DATABASE ${target} FROM PUBLIC`,'close all runtime roles before restore');
  exec(['pg_restore','--single-transaction','--exit-on-error','-U','postgres','-d',target,archive],'restore from 1000-wallet backup');
  assert.equal(rsql(`SELECT bool_and(NOT has_database_privilege(rolname,current_database(),'CONNECT')) FROM pg_roles
    WHERE rolname IN (${roles})`,'verify restore stays closed'),'t');
  const old=()=>JSON.parse(rsql(`SELECT jsonb_build_array(
    (SELECT count(*) FROM sigil_cloud.watches WHERE id IN ('${eraseWatch}','${removeId}')),
    (SELECT count(*) FROM sigil_cloud.wallet_jobs),
    (SELECT count(*) FROM sigil_cloud.staging_monitor_cohort),
    (SELECT enabled FROM sigil_cloud.staging_monitor_cadence),
    (SELECT enabled FROM sigil_cloud.provider_budgets))`,'inspect restored fixture'));
  assert.deepEqual(old(),[2,wallets,wallets,true,true]);
  function apply(candidate) {
    assert.equal(sha(candidate),digest,'independently captured manifest digest mismatch');
    rsql(replay.replace('__P11_MANIFEST_BASE64__',Buffer.from(candidate).toString('base64'))
      .replace('-- P11_RECOVERY_EXTENSION',()=>reset),'replay deletion and opt-out against closed target');
  }
  assert.throws(()=>apply(JSON.stringify({...JSON.parse(raw),watches:[]})),/manifest digest mismatch/);
  assert.deepEqual(old(),[2,wallets,wallets,true,true]);
  apply(raw);
  apply(raw);
  assert.deepEqual(old(),[0,0,0,false,false]);
  assert.equal(rsql(`SELECT count(*) FROM sigil_cloud.watches WHERE chain='solana:devnet'`,'verify exact restored watch count'),String(wallets-perTenant-1));
  assert.equal(rsql(`SELECT count(*) FROM sigil_cloud.accounts WHERE id='${erasedAccount}'`,'verify account remains erased'),'0');
  assert.equal(rsql(tenantDigest(unrelatedAccount),'verify unrelated tenant data after restore'),keptBefore);
  assert.equal(rsql(`SELECT count(*) FROM sigil_cloud.watches WHERE id='${survivorId}'`,'verify unrelated consent'), '1');
  assert.equal(rsql('SELECT count(*) FROM sigil_cloud.wallet_snapshots','verify no restored stale snapshots'),'0');
  assert.equal(rsql('SELECT count(*) FROM sigil_cloud.delegate_exposure_outbox','verify no restored delivery work'),'0');
  assert.equal(rsql(`SELECT count(*) FROM sigil_cloud.watch_removals WHERE watch_id='${removeId}' AND account_id='${activeAccount}'`,
    'preserve exact opt-out marker'),'1');
  console.log('P20 native restore: 1000 pending jobs in backup, tenant-bound deletion and active leases refused, closed idempotent replay, 949 consent rows retained and zero reactivated jobs.');
}
