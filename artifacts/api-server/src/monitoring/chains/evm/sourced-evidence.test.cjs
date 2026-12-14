const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {keccak256}=require('viem');
const {outputFiles:[bundle]}=buildSync({entryPoints:[__dirname+'/sourced-evidence.ts'],bundle:true,
  platform:'node',format:'cjs',packages:'external',write:false});
const mod={exports:{}};
new Function('module','require',bundle.text)(mod,require);
const {readSushiAllowance,SUSHI_RP2,AAVE_V3_POOL,observeProxyImplementation,
  compareProxyObservations}=mod.exports;
const word=n=>'0x'+n.toString(16).padStart(64,'0');
const addr='0x'+'b'.repeat(40);
const block={number:1025n,hash:word(1n),timestamp:1800000000};
const runtime='0xf9b86791ebacf39275775bec89c170be417ccc86a6b0d41bf020058f117337b8';
const proxyRuntime='0x96107dc4006b4c7fecd1827cfb275ffeef31e6194cd50466f85f8eb24ccf2679';
const reader=(edits={})=>({
  readCodeHash:async address=>address===SUSHI_RP2?runtime:address===AAVE_V3_POOL?proxyRuntime:keccak256('0x01'),
  readAllowance:async()=>word(3n),readImplementationWord:async()=>word(BigInt(addr)),
  ...edits,
});

test('historical association requires the reviewed spender, WETH and a current nonzero allowance',async()=>{
  assert.equal((await readSushiAllowance(reader(),async()=>true)).outcome,'verified_match');
  assert.equal((await readSushiAllowance(reader({readAllowance:async()=>word(0n)}),async()=>true)).outcome,'no_matching_permission');
  for(const custom of [
    {readCodeHash:async()=>runtime.replace('f9','f8')},
    {readAllowance:async()=> '0x3'},
    {readAllowance:async()=>{throw Error('offline');}},
  ]) assert.equal((await readSushiAllowance(reader(custom),async()=>true)).outcome,'unavailable');
  assert.equal((await readSushiAllowance(reader(),async()=>false)).outcome,'unavailable');
});

test('proxy observer validates exact scope, slot word, reviewed proxy and implementation bytecode',async()=>{
  const {observation}=await observeProxyImplementation('eip155:1',AAVE_V3_POOL,block,reader());
  assert.equal(observation.implementation,addr);
  assert.equal(observation.implementationCodeHash,keccak256('0x01'));
  assert.equal((await observeProxyImplementation('eip155:8453',AAVE_V3_POOL,block,{})).status,'unsupported');
  assert.equal((await observeProxyImplementation('eip155:1',addr,block,{})).status,'unsupported');
  for(const custom of [
    {readImplementationWord:async()=>word(0n)},
    {readImplementationWord:async()=>word((1n<<160n)|BigInt(addr))},
    {readCodeHash:async()=>keccak256('0x')},
    {readCodeHash:async address=>address===AAVE_V3_POOL?proxyRuntime:keccak256('0x')},
  ]) assert.equal((await observeProxyImplementation('eip155:1',AAVE_V3_POOL,block,reader(custom))).status,'incomplete');
});

test('only ordered matching canonical observations can establish a proxy change',async()=>{
  const {observation:a}=await observeProxyImplementation('eip155:1',AAVE_V3_POOL,block,reader());
  const b={...a,blockNumber:'1026',blockHash:word(2n),timestamp:a.timestamp+12};
  assert.equal(compareProxyObservations(null,a),'first_observation');
  assert.equal(compareProxyObservations(a,b),'incomplete');
  assert.equal(compareProxyObservations(a,b,true),'unchanged');
  assert.equal(compareProxyObservations(a,{...b,implementation:'0x'+'c'.repeat(40)},true),'implementation_changed');
  assert.equal(compareProxyObservations(a,{...b,implementationCodeHash:word(4n)},true),'implementation_code_changed');
  assert.equal(compareProxyObservations(a,{...a,blockHash:word(3n)},true),'incomplete');
  assert.equal(compareProxyObservations(a,{...b,address:addr},true),'incomplete');
  assert.equal(compareProxyObservations(b,a,true),'incomplete');
  assert.equal(compareProxyObservations(a,null),'incomplete');
});
