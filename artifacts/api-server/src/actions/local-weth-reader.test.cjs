const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
process.env.NODE_ENV='production';
const {outputFiles:[bundle]}=buildSync({entryPoints:[__dirname+'/local-weth-reader.ts'],bundle:true,
  platform:'node',format:'cjs',packages:'external',write:false});
const mod={exports:{}};
new Function('module','require',bundle.text)(mod,require);
const {createLocalWethReader}=mod.exports;
const loopback='http://127.0.0.1:8137';
const word=n=>'0x'+n.toString(16).padStart(64,'0');
const genesis=word(200n),head={number:'0x10',hash:word(16n)},previous={number:'15',hash:word(15n)};
const owner='0x'+'1'.repeat(40),spender='0x'+'2'.repeat(40);

function fixture(override) {
  const calls=[];
  return {calls,transport:async (url,options)=>{
    assert.equal(url,loopback);
    assert.equal(options.redirect,'error');
    const request=JSON.parse(options.body);
    calls.push(request);
    const [arg]=request.params;
    const result={eth_chainId:'0x7a69',eth_getBlockByNumber:arg==='0x0'?{number:'0x0',hash:genesis}
      :arg==='0xf'?{number:'0xf',hash:previous.hash}:head,eth_getCode:'0x',eth_call:word(1n)}[request.method];
    return Response.json({jsonrpc:'2.0',id:request.id,result,...override?.(request)});
  }};
}
test('only exact loopback, matching chain and canonical hash can issue a WETH probe',async()=>{
  for (const bad of ['https://127.0.0.1:8137','http://[::1]:8137','http://localhost:8137','http://127.0.0.1:8137/',
    'http://127.0.0.1:8137?url=rpc','http://user@127.0.0.1:8137','https://example.test']) {
    assert.throws(()=>createLocalWethReader(bad,genesis));
  }
  for (const patch of [request=>request.method==='eth_chainId'?{result:'0x1'}:{},
    request=>request.params[0]==='0x0'?{result:{number:'0x0',hash:word(201n)}}:{},
    request=>request.params[0]==='0xf'?{result:{number:'0xf',hash:word(12n)}}:{}]) {
    const f=fixture(patch);
    await assert.rejects(createLocalWethReader(loopback,genesis,f.transport).read(owner,spender,previous));
    assert.equal(f.calls.some(r=>r.method==='eth_call'),false);
  }
  const ok=fixture();
  assert.equal((await createLocalWethReader(loopback,genesis,ok.transport).read(owner,spender,previous)).allowance,word(1n));
  const call=ok.calls.find(r=>r.method==='eth_call');
  assert.equal(call.params[0].data,'0xdd62ed3e'+owner.slice(2).padStart(64,'0')+spender.slice(2).padStart(64,'0'));
  assert.deepEqual(call.params[1],{blockHash:head.hash,requireCanonical:true});
});
