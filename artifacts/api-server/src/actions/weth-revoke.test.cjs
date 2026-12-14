const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {outputFiles:[bundle]}=buildSync({entryPoints:[__dirname+'/weth-revoke.ts'],bundle:true,
  platform:'node',format:'cjs',packages:'external',write:false});
const mod={exports:{}};
new Function('module','require',bundle.text)(mod,require);
const {prepareWethRevoke,verifyWethRevoke,wethRevokeIsHandoffReady,validateWethPayload}=mod.exports;

const now=1800000000000;
const addr=n=>'0x'+n.repeat(40), word=n=>'0x'+n.toString(16).padStart(64,'0');
const anchor={number:'12',hash:word(12n)};
const scope={chain:'eip155:31337',owner:addr('1'),spender:addr('2'),token:'0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  allowanceRaw:'5',observed:{number:'10',hash:word(10n)}};
const wallet={chain:scope.chain,signer:scope.owner};
const genesis=word(123n), fingerprint='0xd0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23';
const reader=(edits={})=>({read:async()=>({genesis,anchor,previousCanonical:true,wethCodeHash:fingerprint,
  ownerHasCode:false,allowance:word(5n)}),receipt:async()=>null,...edits});

test('only exact zero payable value and canonical approve-zero payload for one WETH spender',async()=>{
  const {action}=await prepareWethRevoke(scope,wallet,genesis,reader(),()=>now);
  const {payload}=action;
  assert.equal(payload.data,'0x095ea7b3'+scope.spender.slice(2).padStart(64,'0')+'0'.repeat(64));
  assert.equal(validateWethPayload(payload,scope),true);
  for (const patch of [{value:'0x1'},{to:addr('3')},{from:addr('3')},{chainId:1},{transfer:true},
    {data:payload.data.slice(0,-1)+'1'},{data:payload.data+'00'},{data:payload.data.replace(/^0x095ea7b3/,'0xdeadbeef')}]) {
    assert.equal(validateWethPayload({...payload,...patch},scope),false);
  }
  assert.equal(wethRevokeIsHandoffReady(action,wallet,genesis,now+59999),true);
  assert.equal(wethRevokeIsHandoffReady(action,wallet,genesis,now+60000),false);
});

test('unexpected chain, signer, Permit2, changed rights, wrong bytecode and fork cannot prepare',async()=>{
  const noRead=reader({read:async()=>assert.fail('preflight should stop before requesting state')});
  for (const [input,w] of [[scope,{...wallet,chain:'eip155:1'}],[scope,{...wallet,signer:scope.spender}],
    [{...scope,token:addr('4')},wallet],[{...scope,spender:'0x000000000022d473030f116ddee9f6b43ac78ba3'},wallet]]) {
    assert.equal((await prepareWethRevoke(input,w,genesis,noRead,()=>now)).outcome,'manual_review');
  }
  const state=await reader().read();
  for (const patch of [{previousCanonical:false},{allowance:word(4n)},{wethCodeHash:word(8n)},{ownerHasCode:true},
    {anchor:{number:'9',hash:word(9n)}},{genesis:word(12n)}]) {
    assert.notEqual((await prepareWethRevoke(scope,wallet,genesis,reader({read:async()=>({...state,...patch})}),()=>now)).outcome,'prepared');
  }
});

test('a submitted hash is not confirmation until a matched finalized receipt and independent same-scope read',async()=>{
  const {action}=await prepareWethRevoke(scope,wallet,genesis,reader(),()=>now);
  const hash=word(14n);
  const receipt={genesis,hash,status:'finalized',anchor:{number:'13',hash:word(13n)},payload:action.payload};
  assert.equal((await verifyWethRevoke(action,hash,genesis,reader())).outcome,'pending');
  assert.equal((await verifyWethRevoke(action,hash,genesis,reader({receipt:async()=>({...receipt,status:'reverted'})}))).outcome,'reverted');
  const tampered={...receipt,payload:{...receipt.payload,value:'0x1'}};
  assert.equal((await verifyWethRevoke(action,hash,genesis,reader({receipt:async()=>tampered}))).outcome,'unavailable');
  for (const [raw,expected] of [[0n,'scoped_allowance_cleared'],[3n,'not_cleared']]) {
    const state=await reader().read();
    const result=await verifyWethRevoke(action,hash,genesis,reader({receipt:async()=>receipt,read:async (owner,spender,prior)=>{
      assert.deepEqual([owner,spender,prior],[scope.owner,scope.spender,receipt.anchor]);
      return {...state,allowance:word(raw),anchor:{number:'14',hash:word(14n)}};
    }}));
    assert.equal(result.outcome,expected);
  }
});
