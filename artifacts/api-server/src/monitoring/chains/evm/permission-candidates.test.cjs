const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');
const {keccak256,toHex} = require('viem');
function load() {
  const {outputFiles:[bundle]}=buildSync({entryPoints:[`${__dirname}/permission-candidates.ts`],
    bundle:true,platform:'node',format:'cjs',packages:'external',write:false});
  const module={exports:{}};
  new Function('module','require',bundle.text)(module,require);
  return module.exports;
}
const addr = digit => '0x'+digit.repeat(40);
const hash = digit => '0x'+digit.repeat(64);
const word = n => '0x'+BigInt(n).toString(16).padStart(64,'0');
const padded = address => '0x'+address.slice(2).padStart(64,'0');
const wallet=addr('1'), spender=addr('2'), token=addr('3');
const approval=keccak256(toHex('Approval(address,address,uint256)'));
const operator=keccak256(toHex('ApprovalForAll(address,address,bool)'));
const window={from:8n,to:10n,limit:8};
const row=(options={})=>({address:token,topics:[approval,padded(wallet),padded(spender)],data:word(5),
  blockNumber:'0x9',transactionIndex:'0x1',logIndex:'0x2',blockHash:hash('a'),transactionHash:hash('b'),removed:false,...options});

test('discovers permission identities in canonical receipt order, not active rights',()=>{
  const {parsePermissionCandidates:parse}=load();
  const later=row({transactionIndex:'0x3',logIndex:'0x9',transactionHash:hash('c'),data:word(0)});
  const result=parse([later,row(),row()],wallet,window);
  assert.equal(result.coverage,'bounded');
  assert.equal(result.candidates.length,1);
  assert.deepEqual(result.candidates[0],{kind:'erc20',token,spender,observedBlock:'9',observedTx:hash('c'),observedLog:'9'});
  assert.equal(Object.hasOwn(result.candidates[0],'active'),false);
  assert.equal(Object.hasOwn(result.candidates[0],'amountRaw'),false);
});

test('nft token and operator candidates cannot become fungible permissions',()=>{
  const {parsePermissionCandidates:parse}=load();
  const result=parse([
    row({topics:[approval,padded(wallet),padded(spender),word(42)],data:'0x'}),
    row({topics:[operator,padded(wallet),padded(spender)],data:word(1),logIndex:'0x3'}),
  ],wallet,window);
  assert.deepEqual(result.candidates.map(item=>item.kind),['erc721_token','nft_operator']);
  assert.equal(result.candidates[0].tokenId,'42');
  assert.equal(Object.hasOwn(result.candidates[0],'spender'),false);
});

test('scope mismatch, conflicting block identity, caps and ordering gaps fail closed',()=>{
  const {parsePermissionCandidates:parse}=load();
  for (const bad of [row({removed:true}),row({blockNumber:'0xb'}),row({blockNumber:'0x09'}),
    row({topics:[approval,padded(addr('4')),padded(spender)]}),
    row({topics:[approval,'0x'+'f'.repeat(24)+wallet.slice(2),padded(spender)]}),
    row({topics:[operator,padded(wallet),padded(spender)],data:word(2)})]) {
    assert.deepEqual(parse([bad],wallet,window),{coverage:'unavailable',reason:'invalid_page',candidates:[]});
  }
  for(const rows of [[row(),row({blockHash:hash('e'),logIndex:'0x3'})],[row(),row({transactionHash:hash('c')})],
    [row(),row({transactionHash:hash('c'),transactionIndex:'0x0',logIndex:'0x3'})]]) {
    assert.deepEqual(parse(rows,wallet,window),{coverage:'unavailable',reason:'conflicting_logs',candidates:[]});
  }
  assert.equal(parse([row()],wallet,{...window,limit:1}).coverage,'partial');
  assert.equal(parse([],wallet,window).coverage,'bounded');
  assert.equal(parse({},wallet,window).coverage,'unavailable');
});

test('discovery walks nonoverlapping windows and preserves provider failures and a bound cursor',async()=>{
  const {discoverPermissionCandidates:discover}=load();
  const calls=[];
  const anchor={number:1025n,hash:hash('d')};
  const result=await discover(wallet,anchor,async (from,to)=>{
    calls.push([from,to]);
    if(from===2n)throw Error('rate_limited');
    return [row({blockNumber:'0x400'})];
  });
  assert.deepEqual(calls,[[514n,1025n],[2n,513n],[0n,1n]]);
  assert.equal(result.coverage,'partial');
  assert.deepEqual(result.windows.map(w=>[w.from,w.to,w.status]),[['514','1025','bounded'],['2','513','unavailable'],['0','1','unavailable']]);
  assert.equal(result.candidates.length,1);
  assert.equal(result.next,null);

  const recent={number:3000n,hash:hash('e')};
  const bounded=await discover(wallet,recent,async()=>[]);
  assert.equal(bounded.windows.length,4);
  assert.equal(bounded.coverage,'bounded');
  assert.deepEqual(bounded.next,{wallet,anchorHash:recent.hash,anchorNumber:'3000',nextTo:'952'});
  const tail=await discover(wallet,recent,async()=>[],bounded.next);
  assert.equal(tail.windows[0].to,'952');
  await assert.rejects(()=>discover(wallet,{...recent,hash:hash('f')},async()=>[],bounded.next),/invalid_permission_cursor/);
});
