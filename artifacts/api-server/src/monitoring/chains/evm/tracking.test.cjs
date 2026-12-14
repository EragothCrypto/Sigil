const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {outputFiles:[bundle]}=buildSync({entryPoints:[__dirname+'/tracking.ts'],bundle:true,
  platform:'node',format:'cjs',packages:'external',write:false});
const mod={exports:{}};
new Function('module','require',bundle.text)(mod,require);
const {trackPermissionCandidates}=mod.exports;
const wallet='0x'+'1'.repeat(40);
const word=n=>'0x'+n.toString(16).padStart(64,'0');
const anchor=height=>({number:height,hash:word(height),timestamp:Number(height)});
const reader=(edits={})=>({readLogs:async()=>[],readFinalizedHeader:async n=>anchor(n),
  checkPriorAnchor:async()=>true,...edits});

test('frontier advances only through contiguous windows and survives across runs',async()=>{
  const reads=[];
  const first=await trackPermissionCandidates(wallet,anchor(3000n),reader({
    readLogs:async(from,to)=>{reads.push([from,to]);if(from===1465n)throw Error('offline');return [];},
  }),null);
  assert.deepEqual(reads,[[953n,1464n],[1465n,1976n]]);
  assert.equal(first.found.coverage,'partial');
  assert.equal(first.tracking.checkpoint.blockNumber,'1464');
  const next=await trackPermissionCandidates(wallet,anchor(4000n),reader(),first.tracking);
  assert.equal(next.found.windows[0].from,'1465');
  assert.equal(next.tracking.checkpoint.blockNumber,'3512');
  assert.equal(next.found.coverage,'partial','a four-window budget does not imply catch-up');
  const caught=await trackPermissionCandidates(wallet,anchor(4000n),reader(),next.tracking);
  assert.equal(caught.tracking.checkpoint.blockNumber,'4000');
  assert.equal(caught.found.coverage,'bounded');
  const unchanged=await trackPermissionCandidates(wallet,anchor(4000n),reader({
    readLogs:async()=>assert.fail('no new blocks to fetch'),
  }),caught.tracking);
  assert.deepEqual(unchanged.found.windows,[]);
  assert.equal(unchanged.found.coverage,'bounded');
});

test('failed prior canonicality stops reads; first-window failure cannot move past the gap',async()=>{
  const gap=await trackPermissionCandidates(wallet,anchor(3000n),reader({
    readLogs:async()=>{throw Error('offline');},
  }),null);
  assert.equal(gap.tracking.checkpoint.blockNumber,'952');
  assert.equal(gap.found.coverage,'unavailable');
  await assert.rejects(trackPermissionCandidates(wallet,anchor(3100n),reader({
    checkPriorAnchor:async()=>false,readLogs:async()=>assert.fail('wrong anchor must not continue'),
  }),gap.tracking),/tracking_anchor_unavailable/);
});

test('a known identity is retained without replaying historical logs and malformed tracked data is rejected',async()=>{
  const prior={checkpoint:{blockNumber:'3000',blockHash:word(3000n),timestamp:3000},truncated:true,
    candidates:[{kind:'erc20',token:'0x'+'2'.repeat(40),spender:'0x'+'3'.repeat(40),
      observedTx:word(45n),observedBlock:'1500',observedLog:'0'}]};
  const next=await trackPermissionCandidates(wallet,anchor(3005n),reader({
    readLogs:async (from,to)=>{assert.deepEqual([from,to],[3001n,3005n]);return [];},
  }),prior);
  assert.deepEqual(next.found.candidates,prior.candidates);
  assert.equal(next.found.coverage,'partial','truncated inventory stays visible');
  await assert.rejects(trackPermissionCandidates(wallet,anchor(3005n),reader(),{
    ...prior,candidates:[{...prior.candidates[0],observedBlock:'3001'}],
  }),/tracking_state_invalid/);
});
