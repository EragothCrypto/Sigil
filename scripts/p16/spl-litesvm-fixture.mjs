import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {LiteSVM,TransactionMetadata} from 'litesvm';
import {AccountRole,decompileTransactionMessage,generateKeyPairSigner,getAddressDecoder,getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,getTransactionDecoder,getTransactionEncoder,lamports,none,some} from '@solana/kit';
import {AccountState,getTokenDecoder,getTokenEncoder,TOKEN_PROGRAM_ADDRESS} from '@solana-program/token';
import {createLocalRemediationSession} from '../../artifacts/api-server/src/actions/local-remediation.ts';
import {createLocalSplReader} from '../../artifacts/api-server/src/actions/local-spl-reader.ts';

async function main() {
  const svm=new LiteSVM();
  const [owner,account,mint,delegate]=await Promise.all(Array.from({length:4},()=>generateKeyPairSigner()));
  const chain='solana:localnet';
  const genesis=getAddressDecoder().decode(createHash('sha256').update('sigil-p16-isolated-svm-v1').digest());
  const policy={genesis,programData:'3gvYRKWyXRR9xKWe1ZjPhLY5ZJRN7KDB4rFZFGoJfFk2',
    programSha256:'53e587eee80c786bcfba1450397d92179a0f01def776d19fb4ddf690d64431cc'};
  assert.ok(svm.airdrop(owner.address,lamports(1_000_000_000n)) instanceof TransactionMetadata);
  const tokenData=getTokenEncoder().encode({owner:owner.address,mint:mint.address,delegate:some(delegate.address),
    amount:10n,delegatedAmount:3n,state:AccountState.Initialized,isNative:none(),closeAuthority:none()});
  svm.setAccount({address:account.address,programAddress:TOKEN_PROGRAM_ADDRESS,executable:false,data:tokenData,
    lamports:lamports(svm.minimumBalanceForRentExemption(BigInt(tokenData.length))),space:BigInt(tokenData.length)});
  svm.warpToSlot(10n);
  const accountState=(addresses,min)=>{
    const slot=Number(svm.getClock().slot);
    assert.ok(slot>=min);
    return {context:{slot},value:addresses.map(address=>{
      const state=svm.getAccount(address);
      assert.ok(state.exists);
      return {owner:state.programAddress,executable:state.executable,data:[Buffer.from(state.data).toString('base64'),'base64']};
    })};
  };
  let wire;
  const endpoint='http://127.0.0.1:8899';
  const reader=createLocalSplReader(endpoint,policy,async (url,options)=>{
    assert.equal(url,endpoint);
    const {id,method,params}=JSON.parse(options.body);
    const slot=Number(svm.getClock().slot);
    let result;
    if(method==='getGenesisHash') result=genesis;
    else if(method==='getMultipleAccounts') {
      assert.equal(params[1].commitment,'finalized');
      result=accountState(params[0],params[1].minContextSlot);
    } else if(method==='getLatestBlockhash') {
      assert.equal(params[0].commitment,'finalized');assert.ok(slot>=params[0].minContextSlot);
      result={context:{slot},value:{blockhash:svm.latestBlockhash(),lastValidBlockHeight:slot+100}};
    } else if(method==='getSignatureStatuses') {
      const [[signature]]=params;
      result={value:[svm.getTransaction(signature)?{slot:11,err:null,confirmationStatus:'finalized'}:null]};
    } else if(method==='getTransaction') {
      assert.equal(params[1].encoding,'base64');assert.equal(params[1].commitment,'finalized');
      assert.ok(svm.getTransaction(params[0]));
      result={slot:11,meta:{err:null,innerInstructions:[]},transaction:[wire,'base64']};
    } else assert.fail('Unexpected detached RPC method');
    return Response.json({jsonrpc:'2.0',id,result});
  });
  const scope={chain,owner:owner.address,account:account.address,mint:mint.address,
    delegate:delegate.address,delegatedRaw:'3',observedSlot:10};
  const wallet={chain,signer:owner.address};
  const session=createLocalRemediationSession({kind:'spl',scope,policy,reader},()=>true);
  const review=await session.prepare(wallet);
  assert.equal(review.outcome,'review');
  const handoff=await session.handoff(review.id,wallet);
  assert.equal(handoff.outcome,'wallet_request');
  const unsigned=getTransactionDecoder().decode(Buffer.from(handoff.unsigned,'base64'));
  assert.equal(unsigned.signatures[owner.address],null);
  // These signers are generated in this process and exist only in the isolated VM.
  const [signatureMap]=await owner.signTransactions([unsigned]);
  const tx={...unsigned,signatures:{...unsigned.signatures,...signatureMap}};
  const signature=getSignatureFromTransaction(tx);
  wire=Buffer.from(getTransactionEncoder().encode(tx)).toString('base64');
  const decoded=decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
  assert.equal(decoded.feePayer.address,owner.address);
  assert.equal(decoded.instructions.length,1);
  const [decodedIx]=decoded.instructions;
  assert.deepEqual(decodedIx.accounts.map(a=>[a.address,a.role]),[[account.address,AccountRole.WRITABLE],[owner.address,AccountRole.WRITABLE_SIGNER]]);
  assert.equal((await session.verify(review.id,signature)).outcome,'pending');
  svm.warpToSlot(11n);
  const result=svm.sendTransaction(tx);
  assert.ok(result instanceof TransactionMetadata,'SPL program must actually execute successfully');
  svm.warpToSlot(12n);
  assert.equal((await session.verify(review.id,signature)).outcome,'scoped_delegate_cleared');
  const after=getTokenDecoder().decode(svm.getAccount(account.address).data);
  assert.deepEqual([after.delegate.__option,after.delegatedAmount,after.amount],['None',0n,10n]);
  console.log('P16 isolated LiteSVM: exact reviewed SPL revoke prepared, decoded, executed and independently read back. Balance unchanged.');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
