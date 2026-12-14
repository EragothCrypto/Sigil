import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { load } from '../p11/verify-watch-store.mjs';

const requireApi=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url));
const {encodeFunctionData,keccak256,maxUint256,parseAbi}=requireApi('viem');
const weth='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const fingerprint='0xd0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23';
const provider='https://ethereum.publicnode.com';
const fixtureChain='0x7a69';
const executable=fileURLToPath(new URL('../../tmp/p15-tools/node_modules/@foundry-rs/anvil-win32-amd64/bin/anvil.exe',import.meta.url));
let sequence=0;
const body=(method,params)=>({jsonrpc:'2.0',id:++sequence,method,params});
async function rpc(url,method,params) {
  const request=body(method,params);
  const response=await fetch(url,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
    signal:AbortSignal.timeout(6000),body:JSON.stringify(request)});
  assert.ok(response.ok,method);
  const result=await response.json();
  assert.equal(result.id,request.id);
  assert.ok(Object.hasOwn(result,'result') && !result.error,method);
  return result.result;
}

// Only this artifact read contacts Mainnet; it sends no wallet or transaction data.
assert.equal(await rpc(provider,'eth_chainId',[]),'0x1');
const head=await rpc(provider,'eth_getBlockByNumber',['finalized',false]);
const runtime=await rpc(provider,'eth_getCode',[weth,{blockHash:head.hash,requireCanonical:true}]);
assert.equal(keccak256(runtime),fingerprint);

const reserve=createServer();
reserve.listen(0,'127.0.0.1');
await once(reserve,'listening');
const {port}=reserve.address();
await new Promise(resolve=>reserve.close(resolve));
const local='http://127.0.0.1:'+port;
const anvil=spawn(executable,['--host','127.0.0.1','--port',String(port),'--chain-id','31337','--accounts','2','--silent'],
  {stdio:'ignore',windowsHide:true});
const terminated=new Promise(resolve=>{
  anvil.once('exit',resolve);
  anvil.once('error',resolve);
});
try {
  let ready=false;
  for(let retry=0;retry<30;retry++){
    if(anvil.exitCode!==null) break;
    try {ready=/anvil/i.test(await rpc(local,'web3_clientVersion',[]));if(ready)break;} catch {}
    await delay(100);
  }
  assert.ok(ready,'isolated Anvil process did not start');
  assert.equal(await rpc(local,'eth_chainId',[]),fixtureChain);
  const [owner,spender]=await rpc(local,'eth_accounts',[]);
  assert.ok(owner && spender && owner!==spender);
  await rpc(local,'anvil_setCode',[weth,runtime]);
  const abi=parseAbi(['function deposit() payable','function approve(address spender,uint256 amount) returns (bool)',
    'function transferFrom(address owner,address to,uint256 amount) returns (bool)']);
  const send=async (from,functionName,args=[],value='0x0')=>{
    const tx=await rpc(local,'eth_sendTransaction',[{from,to:weth,gas:'0x493e0',value,data:encodeFunctionData({abi,functionName,args})}]);
    const receipt=await rpc(local,'eth_getTransactionReceipt',[tx]);
    assert.equal(receipt.status,'0x1',functionName);
    await rpc(local,'anvil_mine',['0x42']);
    return BigInt(receipt.blockNumber);
  };
  const {scanEvmPermissions}=load('../chains/evm/wallet-state');
  const methodAllowlist=new Set(['eth_chainId','eth_getBlockByNumber','eth_getLogs','eth_getCode','eth_call']);
  const transport=async (url,init)=>{
    assert.equal(url,provider);
    const request=JSON.parse(init.body);
    assert.ok(methodAllowlist.has(request.method));
    const response=await fetch(local,init);
    if(request.method!=='eth_chainId')return response;
    // Test-only chain identity translation. All blocks, logs and EVM calls are
    // from chain 31337; the production adapter still accepts only chain 1.
    const actual=await response.json();
    assert.equal(actual.id,request.id);
    assert.equal(actual.result,fixtureChain);
    return Response.json({...actual,result:'0x1'});
  };
  let history={tracking:null,proxyBaseline:null};
  const observe=async (minBlock,allowance,balance,fullRange=false)=>{
    const report=await scanEvmPermissions({chain:'eip155:1',wallet:owner},{transport,history});
    assert.ok(report.anchor,report.reason);
    assert.ok(BigInt(report.anchor.number)>=minBlock,'read must include the executed transaction');
    const item=report.items.find(x=>x.kind==='erc20' && x.spender===spender.toLowerCase());
    assert.ok(item,'real Approval log is required to discover the test pair');
    assert.equal(item.allowanceRaw,allowance);
    assert.equal(item.balanceRaw,balance);
    assert.equal(item.fullRange,fullRange);
    assert.equal(item.state,allowance==='0'?'zero':'positive');
    history={tracking:report.tracking,proxyBaseline:null};
    return item;
  };
  await send(owner,'deposit',[],'0x64');
  const active=await observe(await send(owner,'approve',[spender,50n]),'50','100');
  const consumed=await observe(await send(spender,'transferFrom',[owner,spender,15n]),'35','85');
  assert.equal(consumed.observedTx,active.observedTx,'allowance changed without a new Approval log');
  await observe(await send(owner,'approve',[spender,maxUint256]),maxUint256.toString(),'85',true);
  if (process.argv.includes('--p16') || process.argv.includes('--p16-browser')) {
    const {createLocalWethReader,prepareWethRevoke,wethRevokeIsHandoffReady,verifyWethRevoke}=load(
      '../../actions/local-weth-reader','../../actions/weth-revoke');
    const genesis=(await rpc(local,'eth_getBlockByNumber',['0x0',false])).hash;
    const tip=await rpc(local,'eth_getBlockByNumber',['finalized',false]);
    const reader=createLocalWethReader(local,genesis);
    const scope={chain:'eip155:31337',owner:owner.toLowerCase(),spender:spender.toLowerCase(),token:weth,
      allowanceRaw:maxUint256.toString(),observed:{number:BigInt(tip.number).toString(),hash:tip.hash}};
    const wallet={chain:'eip155:31337',signer:scope.owner};
    let hash;
    if(process.argv.includes('--p16-browser')) {
      const {verifyAnvilBrowserHandoff}=await import('../p16/verify-anvil-handoff.mjs');
      const config={kind:'weth',scope,genesis,reader};
      const localRpc=(method,params)=>rpc(local,method,params??[]);
      const mine=()=>rpc(local,'anvil_mine',['0x42']);
      await verifyAnvilBrowserHandoff(config,localRpc,mine,'cancel');
      await verifyAnvilBrowserHandoff(config,localRpc,mine,'expired');
      hash=await verifyAnvilBrowserHandoff(config,localRpc,mine);
    } else {
      const prepared=await prepareWethRevoke(scope,wallet,genesis,reader);
      assert.equal(prepared.outcome,'prepared',prepared.reason);
      const {action}=prepared;
      assert.ok(wethRevokeIsHandoffReady(action,wallet,genesis,Date.now()));
      assert.equal(await rpc(local,'eth_chainId',[]),fixtureChain);
      hash=await rpc(local,'eth_sendTransaction',[{...action.payload,chainId:fixtureChain,gas:'0x493e0'}]);
      assert.equal((await verifyWethRevoke(action,hash,genesis,reader)).outcome,'pending');
      await rpc(local,'anvil_mine',['0x42']);
      assert.equal((await verifyWethRevoke(action,hash,genesis,reader)).outcome,'scoped_allowance_cleared');
    }
    const receipt=await rpc(local,'eth_getTransactionReceipt',[hash]);
    await observe(BigInt(receipt.blockNumber),'0','85');
    console.log('P16 Anvil 31337: independently prepared exact WETH approve-zero, pending before finality, canonical receipt and zero allowance afterward. WETH balance unchanged.');
  } else {
    await observe(await send(owner,'approve',[spender,0n]),'0','85');
    console.log('P15 Anvil 31337: finite grant, consumption without Approval, uint256 max, and revoke passed using canonical hash-pinned state.');
  }
} finally {
  anvil.kill();
  await terminated;
}
