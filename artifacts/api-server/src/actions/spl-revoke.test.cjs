const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {createHash}=require('node:crypto');
const kit=require('@solana/kit');
const spl=require('@solana-program/token');

const clock=()=>1800000000000;
const system='11111111111111111111111111111111';
const loader='BPFLoader2111111111111111111111111111111111';
function load() {
  const {outputFiles:[bundle]}=buildSync({entryPoints:[__dirname+'/spl-revoke.ts'],bundle:true,
    platform:'node',format:'cjs',packages:'external',write:false});
  const mod={exports:{}};
  new Function('module','require',bundle.text)(mod,require);
  return mod.exports;
}
async function fixture() {
  const [owner,account,mint,delegate]=await Promise.all(Array.from({length:4},()=>kit.generateKeyPairSigner().then(s=>s.address)));
  const bytes=Buffer.from('isolated-program-test-fixture');
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const request={chain:'solana:localnet',owner,account,mint,delegate,delegatedRaw:'9',observedSlot:10};
  const wallet={chain:request.chain,signer:owner};
  const policy={genesis:kit.getAddressDecoder().decode(createHash('sha256').update('isolated-chain-test-fixture').digest()),programSha256:sha256};
  const token=(edits={})=>({owner:spl.TOKEN_PROGRAM_ADDRESS,executable:false,data:[Buffer.from(spl.getTokenEncoder().encode({
    owner,mint,delegate:kit.some(delegate),amount:0n,delegatedAmount:9n,state:spl.AccountState.Initialized,
    isNative:kit.none(),closeAuthority:kit.none(),...edits,
  })).toString('base64'),'base64']});
  const view={genesis:policy.genesis,slot:11,accounts:[
    token(),{owner:system,executable:false,data:['','base64']},
    {owner:loader,executable:true,data:[bytes.toString('base64'),'base64']},
  ]};
  return {request,wallet,policy,token,view};
}

test('preparation reads exact state and admits only the official owner-signed SPL revoke instruction',async()=>{
  const {prepareSplRevoke,validateSplRevokeInstruction}=load();
  const {request,wallet,policy,view}=await fixture();
  const result=await prepareSplRevoke(request,wallet,policy,async (accounts,min)=>{
    assert.deepEqual(accounts,[request.account,request.owner,spl.TOKEN_PROGRAM_ADDRESS]);
    assert.equal(min,10);
    return view;
  },clock);
  assert.equal(result.outcome,'prepared');
  assert.equal(result.action.slot,11);
  assert.equal(result.action.expiresAt-clock(),60000);
  const [ix]=result.action.instructions;
  assert.equal(validateSplRevokeInstruction([ix],request),true);
  for (const instructions of [[ix,ix],[{...ix,data:[3]}],[{...ix,data:[5,0]}],
    [{...ix,programAddress:system}],[{...ix,accounts:[...ix.accounts].reverse()}],
    [{...ix,accounts:[ix.accounts[0],{...ix.accounts[1],role:0}]}],[{...ix,value:'1'}]]) {
    assert.equal(validateSplRevokeInstruction(instructions,request),false);
  }
});

test('mismatched signer/chain, stale or substituted state, unknown program and unsupported account fail closed',async()=>{
  const {prepareSplRevoke}=load();
  const {request,wallet,policy,token,view}=await fixture();
  const never=()=>assert.fail('wrong requested scope must not read state');
  for (const invalid of [{...wallet,signer:request.delegate},{...wallet,chain:'solana:mainnet-beta'}]) {
    assert.notEqual((await prepareSplRevoke(request,invalid,policy,never,clock)).outcome,'prepared');
  }
  for (const invalid of [{...view,slot:9},{...view,genesis:request.account},
    {...view,accounts:[token({delegatedAmount:1n}),...view.accounts.slice(1)]},
    {...view,accounts:[token({state:spl.AccountState.Frozen}),...view.accounts.slice(1)]},
    {...view,accounts:[token({delegate:kit.none(),delegatedAmount:0n}),...view.accounts.slice(1)]},
    {...view,accounts:[view.accounts[0],{...view.accounts[1],owner:request.mint},view.accounts[2]]},
    {...view,accounts:[...view.accounts.slice(0,2),{...view.accounts[2],data:['AQ==','base64']}]}]) {
    assert.notEqual((await prepareSplRevoke(request,wallet,policy,async()=>invalid,clock)).outcome,'prepared');
  }
  assert.equal((await prepareSplRevoke(request,wallet,policy,async()=>{throw Error('offline');},clock)).outcome,'unavailable');
});

test('expiry fences handoff and a valid signature never substitutes for the exact finalized reread',async()=>{
  const {prepareSplRevoke,splRevokeIsHandoffReady,verifySplRevoke}=load();
  const {request,wallet,policy,view,token}=await fixture();
  const {action}=await prepareSplRevoke(request,wallet,policy,async()=>view,clock);
  assert.equal(splRevokeIsHandoffReady(action,wallet,policy,action.expiresAt-1),true);
  assert.equal(splRevokeIsHandoffReady(action,wallet,policy,action.expiresAt),false);
  assert.equal(splRevokeIsHandoffReady(action,{...wallet,signer:request.delegate},policy,clock()),false);
  const signature=kit.getBase58Decoder().decode(new Uint8Array(64).fill(5));
  const receipt={genesis:policy.genesis,signature,status:'finalized',slot:12,signer:request.owner,instructions:action.instructions};
  const verify=(r,read)=>verifySplRevoke(action,signature,policy,async()=>r,read);
  const never=()=>assert.fail('an unaccepted receipt must never inspect post-state');
  for (const [actual,expected] of [[{...receipt,status:'pending'},'pending'],[{...receipt,status:'reverted'},'reverted'],
    [{...receipt,signer:request.delegate},'unavailable'],[{...receipt,instructions:[]},'unavailable']]) {
    assert.equal((await verify(actual,never)).outcome,expected);
  }
  assert.equal((await verify(receipt,async()=>view)).outcome,'unavailable','pre-inclusion slot must not be used');
  assert.equal((await verifySplRevoke(action,signature,policy,async()=>({...receipt,messageSha256:'2'.repeat(64)}),
    never,'1'.repeat(64))).outcome,'unavailable','different wire message must not reach finalized account verification');
  assert.equal((await verify(receipt,async()=>({...view,slot:12}))).outcome,'not_cleared');
  assert.equal((await verify(receipt,async(accounts,min)=>{
    assert.deepEqual(accounts,[request.account,request.owner,spl.TOKEN_PROGRAM_ADDRESS]);
    assert.equal(min,12);
    return {...view,slot:13,accounts:[token({delegate:kit.none(),delegatedAmount:0n}),...view.accounts.slice(1)]};
  })).outcome,'scoped_delegate_cleared');
});

test('ProgramData must be immutable and match both the reviewed pointer and runtime',async()=>{
  const {prepareSplRevoke}=load();
  const {request,wallet,policy,view}=await fixture();
  const owner='BPFLoaderUpgradeab1e11111111111111111111111';
  const programData=request.delegate;
  const bytes=Buffer.from('isolated-program-test-fixture');
  const raw=(bytes,executable)=>({owner,executable,data:[bytes.toString('base64'),'base64']});
  const pointer=Buffer.concat([Buffer.from([2,0,0,0]),kit.getAddressEncoder().encode(programData)]);
  const data=Buffer.concat([Buffer.from([3]),Buffer.alloc(44),bytes]);
  const scope={...policy,programData};
  const probe=(p,d)=>prepareSplRevoke(request,wallet,scope,async accounts=>{
    assert.equal(accounts[3],programData);
    return {...view,accounts:[...view.accounts.slice(0,2),raw(p,true),raw(d,false)]};
  },clock);
  assert.equal((await probe(pointer,data)).outcome,'prepared');
  const mutable=Buffer.from(data); mutable[12]=1;
  const wrongRuntime=Buffer.from(data); wrongRuntime[45]^=1;
  const wrongPointer=Buffer.from(pointer); wrongPointer[4]^=1;
  for (const [p,d] of [[pointer,mutable],[pointer,wrongRuntime],[wrongPointer,data]]) {
    assert.equal((await probe(p,d)).outcome,'manual_review');
  }
});
