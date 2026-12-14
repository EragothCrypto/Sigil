const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
function load() {
  const {outputFiles:[bundle]}=buildSync({entryPoints:[`${__dirname}/nft-rights.ts`],bundle:true,platform:'node',format:'cjs',packages:'external',write:false});
  const module={exports:{}};
  new Function('module','require',bundle.text)(module,require);
  return module.exports;
}
const addr=n=>'0x'+n.repeat(40), wallet=addr('1'), operator=addr('2');
const pad=a=>'0x'+a.slice(2).padStart(64,'0');
const word=n=>'0x'+n.toString(16).padStart(64,'0');
const source={observedBlock:'4',observedTx:'0x'+'1'.repeat(64),observedLog:'0'};

test('ERC-721 token approval follows current ownership and current approved address',async()=>{
  const {readNftPermissions,UNISWAP_V3_NFT}=load();
  const candidate={...source,token:UNISWAP_V3_NFT,kind:'erc721_token',tokenId:'42'};
  let approved=0;
  const reader={verifiedInterface:async()=> 'erc721',readNftOwner:async()=>pad(wallet),
    readNftApproved:async()=>{approved++;return pad(operator);}};
  const acquired=(await readNftPermissions(wallet,[candidate],reader)).items[0];
  assert.equal(acquired.state,'positive');
  assert.equal(acquired.spender,operator);
  assert.equal(acquired.tokenId,'42');
  const transferred=(await readNftPermissions(wallet,[candidate],{...reader,readNftOwner:async()=>pad(operator)})).items[0];
  assert.equal(transferred.state,'zero');
  assert.equal(transferred.reason,'owner_changed');
  assert.equal(approved,1);
  const empty=(await readNftPermissions(wallet,[candidate],{...reader,readNftApproved:async()=>word(0n)})).items[0];
  assert.equal(empty.state,'zero');
  const burned=(await readNftPermissions(wallet,[candidate],{...reader,readNftOwner:async()=>{throw Error('revert');}})).items[0];
  assert.equal(burned.state,'unavailable');
});

test('NFT operator rights preserve standard, exact bool and unknown asset count',async()=>{
  const {readNftPermissions,UNISWAP_V3_NFT,ENS_NAME_WRAPPER}=load();
  const tokens=[UNISWAP_V3_NFT,ENS_NAME_WRAPPER];
  const candidates=tokens.map(token=>({...source,token,kind:'nft_operator',spender:operator}));
  const r={verifiedInterface:async token=>token===UNISWAP_V3_NFT?'erc721':'erc1155',
    readNftOperator:async token=>word(token===UNISWAP_V3_NFT?1n:0n)};
  const result=await readNftPermissions(wallet,candidates,r);
  assert.deepEqual(result.items.map(x=>[x.kind,x.standard,x.state]),[
    ['nft_operator','erc721','positive'],['nft_operator','erc1155','zero'],
  ]);
  assert.equal(Object.hasOwn(result.items[0],'balanceRaw'),false);
  const bad=await readNftPermissions(wallet,candidates,{...r,readNftOperator:async()=>word(2n)});
  assert.ok(bad.items.every(x=>x.state==='unavailable'));
  const not721=await readNftPermissions(wallet,[{...source,token:ENS_NAME_WRAPPER,kind:'erc721_token',tokenId:'12'}],
    {...r,readNftOwner:async()=>assert.fail('wrong kind called')});
  assert.equal(not721.items[0].state,'unsupported');
});
