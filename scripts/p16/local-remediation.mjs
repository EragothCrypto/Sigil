import {validUnsignedRevoke} from '/local-spl-wire.mjs';

const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash=/^0x[a-f0-9]{64}$/;
const address=/^0x[a-f0-9]{40}$/;
const base58=/^[1-9A-HJ-NP-Za-km-z]+$/;
const integer=/^(0|[1-9][0-9]{0,77})$/;
const weth='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const node=id=>document.getElementById(id);
let capability=location.hash.slice(1);
history.replaceState(null,'',location.pathname);
const status=node('status'), reviewButton=node('review'), walletButton=node('wallet'), verifyButton=node('verify');
let context, reviewed, submitted, running=false;

function isScope(value) {
  const {kind,scope,genesis}=value ?? {};
  if (!scope) return false;
  if (kind==='weth') return scope.chain==='eip155:31337' && hash.test(genesis) &&
    address.test(scope.owner) && address.test(scope.spender) && scope.token===weth && integer.test(scope.allowanceRaw);
  return kind==='spl' && scope.chain==='solana:localnet' && [genesis,scope.owner,scope.account,scope.mint,scope.delegate]
    .every(v=>typeof v==='string' && v.length>=32 && v.length<=44 && base58.test(v)) && integer.test(scope.delegatedRaw);
}
function sameScope(scope) {
  return scope && Object.keys(scope).length===Object.keys(context.scope).length &&
    Object.keys(context.scope).every(key=>key==='observed' ?
      scope.observed?.number===context.scope.observed.number&&scope.observed?.hash===context.scope.observed.hash
      : scope[key]===context.scope[key]);
}
async function request(path,body) {
  const response=await fetch('/api/local-remediation/'+path,{
    method:body?'POST':'GET',credentials:'omit',cache:'no-store',redirect:'error',
    headers:{Authorization:'Bearer '+capability,...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000),
  });
  if(!response.ok) throw Error('local_request_unavailable');
  return response.json();
}
function walletBridge() {
  return window.sigilLocalTestWallet;
}
function sameCheckpoint(a,b) {
  if (!a || !b) return false;
  return context.kind==='spl' ? a.slot===b.slot : a.number===b.number && a.hash===b.hash;
}
async function getWallet(bridge,finalized) {
  if (!bridge || typeof bridge.readContext!=='function' || typeof bridge.requestRevocation!=='function') {
    throw Error('no_local_wallet');
  }
  const value=await bridge.readContext(finalized ? Object.freeze({...finalized}) : undefined);
  if (bridge!==walletBridge() || value?.chain!==context.scope.chain ||
      value.signer!==context.scope.owner || value.genesis!==context.genesis ||
      (finalized && !sameCheckpoint(value.finalized,finalized))) throw Error('wallet_scope_mismatch');
  return {chain:value.chain,signer:value.signer};
}
function payloadForWallet(value) {
  if (value?.outcome!=='wallet_request' || value.kind!==context.kind || value.expiresAt!==reviewed.expiresAt ||
      Date.now()>=reviewed.expiresAt) throw Error('prepare_again');
  const finalized=value.finalized;
  if (value.kind==='weth') {
    const tx=value.payload;
    if (!tx || Object.keys(tx).length!==5 || tx.chainId!==31337 || tx.from!==context.scope.owner ||
        tx.to!==weth || tx.value!=='0x0' || !integer.test(finalized?.number) || !hash.test(finalized?.hash) ||
        BigInt(finalized.number)<BigInt(reviewed.finalized.number) ||
        tx.data!==`0x095ea7b3${context.scope.spender.slice(2).padStart(64,'0')}${'0'.repeat(64)}`) throw Error('payload_changed');
    return {kind:'weth',payload:tx,finalized};
  }
  if (!Number.isSafeInteger(finalized?.slot) || finalized.slot<reviewed.finalized.slot ||
      !validUnsignedRevoke(value.unsigned,context.scope,value.blockhash)) throw Error('payload_changed');
  return {kind:'spl',unsigned:value.unsigned,blockhash:value.blockhash,finalized};
}
const messages={
  no_local_wallet:'No isolated test-wallet adapter is available.',
  wallet_scope_mismatch:'Select the expected owner and exact local test network in your wallet.',
  prepare_again:'The permission, signer or verification window changed. Check again.',
  payload_changed:'Unexpected payload. No wallet request was made.',
  local_request_unavailable:'The local check is unavailable. No revocation was verified.',
};
async function task(fn) {
  if (running) return;
  running=true;
  for(const button of [reviewButton,walletButton,verifyButton]) button.disabled=true;
  try {await fn();}
  catch(error) {status.textContent=messages[error?.message]??'The wallet request did not complete. No revocation was verified.';}
  finally {
    running=false;
    for(const button of [reviewButton,walletButton,verifyButton]) button.disabled=false;
  }
}
reviewButton.addEventListener('click',()=>void task(async()=>{
  reviewed=null;
  walletButton.hidden=true;
  node('evidence').hidden=true;
  status.textContent='Reading finalized permission state.';
  const wallet=await getWallet(walletBridge());
  const result=await request('prepare',wallet);
  const evidence=result.finalized;
  if(result.outcome!=='review' || !uuid.test(result.id) || result.kind!==context.kind || !sameScope(result.scope) ||
      !Number.isSafeInteger(result.expiresAt) || result.expiresAt<=Date.now() || result.expiresAt>Date.now()+60000 ||
      (context.kind==='spl' ? !Number.isSafeInteger(evidence?.slot) || evidence.slot<0
        : !integer.test(evidence?.number) || !hash.test(evidence?.hash))) throw Error('prepare_again');
  reviewed=result;
  node('finality').textContent=context.kind==='spl'? `Solana slot ${evidence.slot}`
    : `Ethereum block ${evidence.number} (${evidence.hash})`;
  node('evidence').hidden=false;
  status.textContent='Permission verified. Review the identities before opening the test wallet.';
  walletButton.hidden=false;
}));
walletButton.addEventListener('click',()=>void task(async()=>{
  if(!reviewed || Date.now()>=reviewed.expiresAt) {walletButton.hidden=true;throw Error('prepare_again');}
  const bridge=walletBridge();
  const wallet=await getWallet(bridge);
  status.textContent='Checking the permission again before opening the wallet.';
  const requestBody=payloadForWallet(await request('handoff',{id:reviewed.id,...wallet}));
  walletButton.hidden=true;
  reviewButton.hidden=true;
  await getWallet(bridge,requestBody.finalized);
  if (Date.now()>=reviewed.expiresAt) throw Error('prepare_again');
  status.textContent='Review and confirm separately in your test wallet.';
  const result=await bridge.requestRevocation({...requestBody,genesis:context.genesis,chain:wallet.chain,signer:wallet.signer,
    expiresAt:reviewed.expiresAt});
  if(typeof result!=='string' || (context.kind==='weth'?!hash.test(result):
      result.length<64||result.length>88||!base58.test(result))) throw Error('unrecognized_wallet_response');
  submitted=result;
  status.textContent='Wallet returned a transaction reference. Revocation is not verified.';
  verifyButton.hidden=false;
}));
verifyButton.addEventListener('click',()=>void task(async()=>{
  if(!submitted || !reviewed) throw Error('prepare_again');
  const result=await request('verify',{id:reviewed.id,submission:submitted});
  if ((context.kind==='spl'&&result.outcome==='scoped_delegate_cleared'&&Number.isSafeInteger(result.slot)) ||
      (context.kind==='weth'&&result.outcome==='scoped_allowance_cleared'&&integer.test(result.anchor?.number)&&hash.test(result.anchor?.hash))) {
    const at=context.kind==='spl'?`slot ${result.slot}`:`block ${result.anchor.number}`;
    status.textContent=`Checked permission cleared at finalized ${at}. A matching transaction was observed; other permissions were not checked.`;
    verifyButton.hidden=true;
  } else {
    status.textContent=({pending:'Transaction not finalized. No revocation verified.',
      reverted:'The matching transaction failed. No revocation verified.',
      not_cleared:'The checked permission is not cleared in the finalized state.'})[result.outcome]??
      'Finalized result unavailable. No revocation verified.';
  }
}));

async function start() {
  if(location.protocol!=='http:' || location.hostname!=='127.0.0.1' || !location.port || !tokenPattern.test(capability)) {
    capability='';status.textContent='Local test access is unavailable.';return;
  }
  try {
    const started=await request('start',{});
    if (!tokenPattern.test(started.capability)) throw Error('local_request_unavailable');
    capability=started.capability;
    const candidate=await request('context');
    if(!isScope(candidate)) throw Error('local_request_unavailable');
    context=candidate;
    const {scope}=context;
    node('operation').textContent=context.kind==='spl'?'Revoke one legacy SPL delegate':'Set one WETH allowance to zero';
    const rows=[['Network',scope.chain],['Required signer',scope.owner],...(context.kind==='spl'
      ? [['Token account',scope.account],['Mint',scope.mint],['Delegate before action',scope.delegate],['Delegated amount before action (raw)',scope.delegatedRaw]]
      : [['WETH contract',scope.token],['Spender',scope.spender],['Allowance before action (raw)',scope.allowanceRaw],['ETH value (gas excluded)','0']])];
    for(const [label,value] of rows) {
      const row=document.createElement('div'), term=document.createElement('dt'), data=document.createElement('dd');
      term.textContent=label;data.textContent=value;row.append(term,data);node('identities').append(row);
    }
    node('permission').hidden=false;
    status.textContent='Check this exact test permission before opening a wallet.';
  } catch {capability='';status.textContent='Local test access is unavailable.';}
}
void start();
