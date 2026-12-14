const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const kit=require('@solana/kit');
const spl=require('@solana-program/token');
process.env.NODE_ENV='production';
const {outputFiles:[bundle]}=buildSync({entryPoints:[__dirname+'/local-spl-reader.ts'],bundle:true,
  platform:'node',format:'cjs',packages:'external',write:false});
const mod={exports:{}};
new Function('module','require',bundle.text)(mod,require);
const {createLocalSplReader}=mod.exports;
const loopback='http://127.0.0.1:8899';
const genesis=kit.getBase58Decoder().decode(new Uint8Array(32).fill(5));
const policy={genesis,programSha256:'5'.repeat(64)};
const publicGenesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

function fixture(replies) {
  const calls=[];
  return {calls,transport:async(url,init)=>{
    assert.equal(url,loopback);assert.equal(init.redirect,'error');
    const request=JSON.parse(init.body);
    calls.push(request);
    assert.ok(Object.hasOwn(replies,request.method));
    return Response.json({jsonrpc:'2.0',id:request.id,result:replies[request.method]});
  }};
}
test('only exact loopback and non-public genesis can read the exact finalized account set',async()=>{
  const [owner,account]=await Promise.all([kit.generateKeyPairSigner(),kit.generateKeyPairSigner()]);
  const accounts=[account.address,owner.address,spl.TOKEN_PROGRAM_ADDRESS];
  assert.throws(()=>createLocalSplReader('http://localhost:8899',policy));
  assert.throws(()=>createLocalSplReader(loopback,{...policy,genesis:publicGenesis}));
  const bad=fixture({getGenesisHash:publicGenesis});
  await assert.rejects(createLocalSplReader(loopback,policy,bad.transport).read(accounts,10));
  const f=fixture({getGenesisHash:genesis,getMultipleAccounts:{context:{slot:11},value:[null,null,null]}});
  const reader=createLocalSplReader(loopback,policy,f.transport);
  assert.equal((await reader.read(accounts,10)).slot,11);
  assert.deepEqual(f.calls[1].params,[accounts,{encoding:'base64',commitment:'finalized',minContextSlot:10}]);
  await assert.rejects(reader.read([...accounts,owner.address],10));
});

test('receipt verifies actual signed wire transaction and refuses extra instructions or pending as final',async()=>{
  const [owner,token]=await Promise.all([kit.generateKeyPairSigner(),kit.generateKeyPairSigner()]);
  const lifetime={blockhash:genesis,lastValidBlockHeight:20n};
  const base=kit.setTransactionMessageLifetimeUsingBlockhash(lifetime,
    kit.setTransactionMessageFeePayerSigner(owner,kit.createTransactionMessage({version:'legacy'})));
  const ix=spl.getRevokeInstruction({source:token.address,owner});
  const run=async (instructions,status='finalized',edit=x=>x)=>{
    const tx=await kit.signTransactionMessageWithSigners(kit.appendTransactionMessageInstructions(instructions,base));
    const signature=kit.getSignatureFromTransaction(tx);
    const wire=Buffer.from(kit.getTransactionEncoder().encode(tx)).toString('base64');
    const f=fixture({getGenesisHash:genesis,getSignatureStatuses:{value:[{slot:11,confirmationStatus:status,err:null}]},
      getTransaction:{slot:11,meta:{err:null},transaction:[edit(wire),'base64']}});
    return createLocalSplReader(loopback,policy,f.transport).receipt(signature);
  };
  assert.equal((await run([ix])).signer,owner.address);
  assert.equal((await run([ix],'confirmed')).status,'pending');
  await assert.rejects(run([ix,ix]));
  await assert.rejects(run([ix],'finalized',v=>{
    const bytes=Buffer.from(v,'base64');bytes[1]^=1;return bytes.toString('base64');
  }));
});
