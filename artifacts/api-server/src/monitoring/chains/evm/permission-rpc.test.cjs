const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
function load() {
  const {outputFiles:[bundle]}=buildSync({entryPoints:[`${__dirname}/permission-rpc.ts`],bundle:true,platform:'node',format:'cjs',packages:'external',write:false});
  const module={exports:{}};
  new Function('module','require',bundle.text)(module,require);
  return module.exports;
}
const wallet='0x'+'1'.repeat(40), token='0x'+'2'.repeat(40), spender='0x'+'3'.repeat(40);
const hash='0x'+'a'.repeat(64), now=1800000000000;
const header={number:'0x400',hash,timestamp:'0x'+(now/1000).toString(16)};
const word='0x'+'0'.repeat(64);
function fixture(override) {
  const calls=[];
  const transport=async(url,init)=>{
    const request=JSON.parse(init.body);
    calls.push({url,redirect:init.redirect,...request});
    const value={eth_chainId:'0x1',eth_getBlockByNumber:header,eth_getLogs:[],eth_getCode:'0x6000',eth_getStorageAt:word,eth_call:word}[request.method];
    return Response.json({jsonrpc:'2.0',id:request.id,result:value,...override?.(request,calls.length)});
  };
  return {calls,transport,clock:()=>now};
}

test('one verified canonical anchor scopes owner logs and both fixed ERC-20 selectors',async()=>{
  const {createPermissionRpc}=load();
  const f=fixture();
  const rpc=createPermissionRpc(wallet,f);
  await assert.rejects(()=>rpc.readBalance(token));
  assert.equal(f.calls.length,0);
  assert.deepEqual(await rpc.pin(),{number:1024n,hash,timestamp:now/1000});
  await rpc.readLogs(513n,1024n);
  await assert.rejects(()=>rpc.readLogs(512n,1024n));
  await assert.rejects(()=>rpc.readLogs(900n,1025n));
  await rpc.readCode(token);
  await rpc.readAllowance(token,spender);
  await rpc.readBalance(token);
  assert.equal(await rpc.stillCanonical(),true);
  assert.ok(f.calls.every(c=>c.url==='https://ethereum.publicnode.com'&&c.redirect==='error'));
  const logs=f.calls.find(c=>c.method==='eth_getLogs').params[0];
  assert.deepEqual([logs.fromBlock,logs.toBlock,logs.topics[1]],['0x201','0x400','0x'+'0'.repeat(24)+wallet.slice(2)]);
  assert.equal(logs.topics[0].length,2);
  for(const item of f.calls.filter(c=>['eth_call','eth_getCode'].includes(c.method))){
    assert.deepEqual(item.params[1],{blockHash:hash,requireCanonical:true});
  }
  const reads=f.calls.filter(c=>c.method==='eth_call');
  assert.equal(reads[0].params[0].data.slice(0,10),'0xdd62ed3e');
  assert.equal(reads[1].params[0].data.slice(0,10),'0x70a08231');
  assert.equal(reads[0].params[0].to,token);
});

test('proxy storage read only uses the fixed implementation slot and canonical anchor',async()=>{
  const {createPermissionRpc}=load();
  const f=fixture();
  const rpc=createPermissionRpc(wallet,f);
  await assert.rejects(()=>rpc.readImplementationWord(token));
  assert.equal(f.calls.length,0);
  await rpc.pin();
  assert.equal(await rpc.readImplementationWord(token),word);
  assert.deepEqual(f.calls.at(-1).params,[token,
    '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',{blockHash:hash,requireCanonical:true}]);
  const broken=createPermissionRpc(wallet,fixture(r=>r.method==='eth_getStorageAt'?{result:'0x0'}:{}));
  await broken.pin();
  await assert.rejects(()=>broken.readImplementationWord(token),/invalid_implementation_word/);
});

test('a persisted prior anchor must still match its exact canonical hash, height and timestamp',async()=>{
  const {createPermissionRpc}=load();
  const previous={blockNumber:'1023',blockHash:'0x'+'b'.repeat(64),timestamp:now/1000-86400};
  const f=fixture(r=>r.method==='eth_getBlockByNumber'&&r.params[0]==='0x3ff'?
    {result:{number:'0x3ff',hash:previous.blockHash,timestamp:'0x'+previous.timestamp.toString(16)}}:{});
  const rpc=createPermissionRpc(wallet,f);
  await rpc.pin();
  assert.equal(await rpc.checkPriorAnchor(previous),true);
  assert.equal(await rpc.checkPriorAnchor({...previous,blockHash:'0x'+'c'.repeat(64)}),false);
  assert.equal(await rpc.checkPriorAnchor({...previous,timestamp:previous.timestamp+1}),false);
  assert.equal(await rpc.checkPriorAnchor({...previous,blockNumber:'1025'}),false);
  assert.equal(await rpc.stillCanonical(),true);
});

test('other chain, stale head, bad envelope, reorg and block-hash failure are not usable',async()=>{
  const {createPermissionRpc}=load();
  for(const override of [
    () => ({result:'0x5'}),
    request=> request.method==='eth_getBlockByNumber' ? {result:{...header,timestamp:'0x1'}} : {},
    request=> ({id:request.id+1}),
  ]) await assert.rejects(()=>createPermissionRpc(wallet,fixture(override)).pin());
  const f=fixture(request=>request.method==='eth_call'?{error:{code:-32001}}:
    request.method==='eth_getBlockByNumber'&&request.params[0]!=='finalized'?{result:{...header,hash:'0x'+'b'.repeat(64)}}:{});
  const rpc=createPermissionRpc(wallet,f);
  await rpc.pin();
  await assert.rejects(()=>rpc.readAllowance(token,spender));
  assert.equal(f.calls.filter(c=>c.method==='eth_call').length,1);
  assert.equal(await rpc.stillCanonical(),false);
  await assert.rejects(()=>rpc.readCode(token));
});

test('continuation stays on the original finalized hash and final check retains a reserved call',async()=>{
  const {createPermissionRpc}=load();
  const f=fixture(request=>request.method==='eth_getBlockByNumber' && request.params[0]==='finalized' ?
    {result:{...header,number:'0x401',hash:'0x'+'b'.repeat(64)}} : {});
  const rpc=createPermissionRpc(wallet,f);
  const cursor={wallet,anchorHash:hash,anchorNumber:'1024',nextTo:'512'};
  assert.equal((await rpc.pin(cursor)).hash,hash);
  for(let i=0;i<20;i++) await rpc.readBalance(token);
  await assert.rejects(()=>rpc.readBalance(token),/permission_rpc_budget/);
  assert.equal(await rpc.stillCanonical(),true);
  assert.equal(rpc.attempts,24);
  const changed=fixture(request=>request.method==='eth_getBlockByNumber' ? {result:{...header,hash:'0x'+'b'.repeat(64)}}:{});
  await assert.rejects(()=>createPermissionRpc(wallet,changed).pin(cursor),/permission_cursor_not_canonical/);
});
