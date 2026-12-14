const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {outputFiles:[bundle]}=buildSync({entryPoints:[__dirname+'/watch-store.ts'],bundle:true,
  platform:'node',format:'cjs',packages:'external',write:false});
const mod={exports:{}};
new Function('module','require',bundle.text)(mod,require);
const {createCloudWatchStore}=mod.exports;
const account='cccccccc-0000-4000-8000-000000000003';
const chain='eip155:1';
const address=i=>'0x'+String(i).repeat(40);
const selection=ids=>({consent:{affirmed:true,version:'cloud-watch-v1'},watches:ids.map(i=>({chain,address:address(i),label:'Fixture '+i}))});
const row=i=>({id:account,chain,address:address(i),label:'Fixture '+i,consentVersion:'cloud-watch-v1',consentedAt:new Date()});
function fixture(policy,existing=[row(1)]) {
  const reads=[];
  return {reads,store:createCloudWatchStore(async()=>({
    release(){},
    async query(statement,args) {
      reads.push(statement.trim());
      if(statement.includes('FROM sigil_cloud.accounts')) return {rows:[{id:account,createdAt:new Date(),watchOrder:'recent'}]};
      if(statement.includes('ORDER BY consented_at')) return {rows:existing};
      if(statement.includes('own_local_entitlements')) {
        if(policy instanceof Error) throw policy;
        return {rows:[{policy}]};
      }
      if(statement.includes('INSERT INTO sigil_cloud.watches')) existing=[...existing,row(Number(args[2].slice(2,3)))];
      return {rows:[]};
    },
  }),{localEntitlements:true})};
}
const policy={version:'local-entitlements-v1',state:'ready',tier:'compact_test',walletLimit:3,intervalHours:48};

test('bounded imports recheck policy under the existing per-account lock, while replay remains idempotent',async()=>{
  const {store,reads}=fixture(policy);
  assert.equal((await store.importSelected(account,selection([1,2,3]))).length,3);
  await assert.rejects(store.importSelected(account,selection([4])),{code:'watch_limit'});
  await store.importSelected(account,selection([1]));
  const locks=reads.filter(sql=>sql.includes('pg_advisory_xact_lock'));
  assert.equal(locks.length,3);
  assert.ok(reads.indexOf(locks[0])<reads.findIndex(sql=>sql.includes('own_local_entitlements')));
  assert.equal(reads.filter(sql=>sql.includes('INSERT INTO sigil_cloud.watches')).length,2);
});
test('failed or downgraded policy prevents only new writes and never hides already stored watches',async()=>{
  for(const unavailable of [null,{...policy,state:'expired'},new Error('provider offline'),{...policy,walletLimit:99}]) {
    const {store}=fixture(unavailable,[row(1),row(2),row(3),row(4)]);
    await assert.rejects(store.importSelected(account,selection([5])),{code:'entitlement_unavailable'});
    assert.equal((await store.list(account)).length,4);
    assert.equal((await store.importSelected(account,selection([3]))).length,4);
    assert.equal((await store.exportAccount(account)).watches.length,4);
  }
});
