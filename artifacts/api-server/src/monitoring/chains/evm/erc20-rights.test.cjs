const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
function load() {
  const {outputFiles:[bundle]}=buildSync({entryPoints:[`${__dirname}/erc20-rights.ts`],bundle:true,platform:'node',format:'cjs',packages:'external',write:false});
  const module={exports:{}};
  new Function('module','require',bundle.text)(module,require);
  return module.exports;
}
const max=(1n<<256n)-1n;
const word=n=>'0x'+n.toString(16).padStart(64,'0');
const token='0x'+'2'.repeat(40);
const spender='0x'+'3'.repeat(40);
const fixtureCandidate={kind:'erc20',token,spender,observedBlock:'4',observedTx:'0x'+'1'.repeat(64),observedLog:'0'};
const nft={...fixtureCandidate,kind:'nft_operator'};
const input = (allowance,balance) => ({
  verifiedInterface:async()=>true,readAllowance:async()=>word(allowance),readBalance:async()=>word(balance),
});

test('current words, not discovery logs, distinguish consumed/zero/full-range and zero balance',async()=>{
  const {readErc20Permissions}=load();
  for(const [allowance,balance,state,cap] of [[0n,35n,'zero',0n],[2n,6n,'positive',2n],
    [max,4n,'positive',4n],[5n,0n,'positive',0n]]) {
    const r=await readErc20Permissions([fixtureCandidate],input(allowance,balance));
    const item=r.items[0];
    assert.equal(item.state,state);
    assert.equal(item.allowanceRaw,String(allowance));
    assert.equal(item.balanceRaw,String(balance));
    assert.equal(item.allowanceBalanceCapRaw,String(cap));
    assert.equal(item.fullRange,allowance===max);
  }
});

test('unverified contract or another interface never becomes a current or zero ERC-20 right',async()=>{
  const {readErc20Permissions}=load();
  const bad={verifiedInterface:async()=>false,readAllowance:async()=>assert.fail('unsupported contract called'),
    readBalance:async()=>assert.fail('unsupported contract called')};
  const r=await readErc20Permissions([fixtureCandidate,nft],bad);
  assert.deepEqual(r.items.map(x=>[x.state,x.reason]),[['unsupported','token_interface_not_reviewed'],['unsupported','different_permission_kind']]);
  const failed=await readErc20Permissions([fixtureCandidate],{...input(0n,0n),readAllowance:async()=> '0x00'});
  assert.equal(failed.items[0].state,'unavailable');
  assert.equal(Object.hasOwn(failed.items[0],'allowanceRaw'),false);
  assert.equal((await readErc20Permissions([fixtureCandidate],{...input(0n,0n),readBalance:async()=>{throw Error('429');}})).items[0].state,'unavailable');
});
