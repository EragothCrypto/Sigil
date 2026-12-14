const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {keccak256,toHex}=require('viem');
function load() {
  const {outputFiles:[bundle]}=buildSync({entryPoints:[`${__dirname}/wallet-state.ts`],bundle:true,platform:'node',format:'cjs',packages:'external',write:false});
  const module={exports:{}};
  new Function('module','require',bundle.text)(module,require);
  return module.exports;
}
const wallet='0x'+'1'.repeat(40), token='0x'+'2'.repeat(40), spender='0x'+'3'.repeat(40), weth='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const hash='0x'+'a'.repeat(64), topic=keccak256(toHex('Approval(address,address,uint256)'));
const pad=value=>'0x'+value.slice(2).padStart(64,'0');
const word=n=>'0x'+n.toString(16).padStart(64,'0');
const scoped={chain:'eip155:1',wallet};
const sushi='0x044b75f554b886a065b9567891e45c79542d7357';
const anchor={number:1025n,hash,timestamp:1800000000};
const log=(address,atAnchor=false)=>({address,topics:[topic,pad(wallet),pad(spender)],
  data:word(99n),blockNumber:atAnchor?'0x401':'0x400',blockHash:atAnchor?hash:'0x'+'e'.repeat(64),
  transactionIndex:'0x0',logIndex:'0x1',transactionHash:'0x'+'b'.repeat(64),removed:false});
const reader=(details={})=>({
  pin:async()=>anchor,stillCanonical:async()=>true,
  readLogs:async from=>from===514n?[log(weth)]:[],
  readCode:async()=> '0x00',readAllowance:async()=>word(0n),readBalance:async()=>word(12n),
  readCodeHash:async()=> '0xf9b86791ebacf39275775bec89c170be417ccc86a6b0d41bf020058f117337b8',
  ...details,
});
const reviewed=async(_,address)=>address===weth;

test('assembled report separates bounded discovery and canonical current rights',async()=>{
  const {assembleEvmPermissionReport:assemble}=load();
  const clean=await assemble(scoped,reader(),{verifiedErc20:reviewed});
  assert.equal(clean.version,'evm-permissions-v2');
  assert.equal(clean.status,'no_match');
  assert.equal(clean.discovery.coverage,'bounded');
  assert.equal(clean.anchor.number,'1025');
  assert.equal(clean.items[0].allowanceRaw,'0');
  const positive=await assemble(scoped,reader({
    readLogs:async from=>{if(from===514n)return [log(weth)];throw Error('429');},readAllowance:async()=>word(2n),
  }),{verifiedErc20:reviewed});
  assert.equal(positive.status,'review');
  assert.equal(positive.discovery.coverage,'partial');
  assert.equal(positive.items[0].allowanceRaw,'2');
  assert.equal(positive.capabilities.permit2,'unsupported');
});

test('wrong chain, provider gap, contradictory anchor and unreviewed scope cannot produce zero-right evidence',async()=>{
  const {assembleEvmPermissionReport:assemble}=load();
  const unsupported=await assemble({...scoped,chain:'eip155:8453'},reader({pin:async()=>assert.fail('wrong chain sent')}));
  assert.equal(unsupported.status,'unsupported');
  for(const [rpc,reason] of [[reader({stillCanonical:async()=>false}),'anchor_unavailable'],
    [reader({pin:async()=>{throw Error('stale');}}),'pin_unavailable']]){
    const r=await assemble(scoped,rpc,{verifiedErc20:reviewed});
    assert.equal(r.status,'unavailable');
    assert.equal(r.reason,reason);
    assert.deepEqual(r.items,[]);
    assert.equal(r.incident,null);
  }
  const foreign=await assemble(scoped,reader({readLogs:async from=>from===514n?[log(token)]:[]}),{verifiedErc20:reviewed});
  assert.equal(foreign.status,'partial');
  assert.equal(foreign.items[0].state,'unsupported');
  const conflict=await assemble(scoped,reader({readLogs:async from=>from===514n?
    [{...log(weth,true),blockHash:'0x'+'d'.repeat(64)}]:[]}),{verifiedErc20:reviewed});
  assert.equal(conflict.status,'partial');
  assert.equal(conflict.discovery.windows[0].reason,'conflicting_logs');
  assert.deepEqual(conflict.items,[]);
});

test('known historical pair does not require discovery but still requires current canonical state',async()=>{
  const {assembleEvmPermissionReport:assemble}=load();
  const scan = (details)=>assemble(scoped,reader({readLogs:async()=>[],...details}),{verifiedErc20:reviewed});
  const positive=await scan({readAllowance:async (token,spender)=>{
    assert.equal(token,weth);assert.equal(spender,sushi);return word(2n);
  }});
  assert.equal(positive.status,'review');
  assert.equal(positive.incident.outcome,'verified_match');
  assert.equal(positive.incident.allowanceRaw,'2');
  assert.deepEqual(positive.items,[]);
  assert.equal((await scan({})).incident.outcome,'no_matching_permission');
  const missing=await scan({readCodeHash:async()=>{throw Error('429');}});
  assert.equal(missing.status,'partial');
  assert.equal(missing.incident.outcome,'unavailable');
  const reorg=await scan({stillCanonical:async()=>false,readAllowance:async()=>word(2n)});
  assert.equal(reorg.incident,null);
});

test('an opted-in Aave watch reports proxy changes separately and preserves prior successful observation on outage',async()=>{
  const {assembleEvmPermissionReport:assemble}=load();
  const aave='0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2';
  const older='0x'+'c'.repeat(40), newer='0x'+'d'.repeat(40);
  const history={tracking:null,proxyBaseline:{chain:scoped.chain,address:aave,implementation:older,
    implementationCodeHash:word(8n),blockNumber:'1024',blockHash:word(1n),timestamp:anchor.timestamp-12}};
  const scan=(overrides)=>assemble({...scoped,wallet:aave},reader({
    readLogs:async()=>[],readCodeHash:async address=>address===aave?
      '0x96107dc4006b4c7fecd1827cfb275ffeef31e6194cd50466f85f8eb24ccf2679':word(9n),
    checkPriorAnchor:async item=>item===history.proxyBaseline,
    readImplementationWord:async()=>pad(newer),...overrides,
  }),{history,verifiedErc20:reviewed});
  const changed=await scan({});
  assert.equal(changed.proxy.comparison,'implementation_changed');
  assert.equal(changed.proxyBaseline.implementation,newer);
  assert.equal(changed.items.length,0);
  const missing=await scan({readImplementationWord:async()=>{throw Error('offline');}});
  assert.equal(missing.proxy.comparison,'incomplete');
  assert.equal(missing.proxy.observation,null);
  assert.deepEqual(missing.proxyBaseline,history.proxyBaseline);
});
