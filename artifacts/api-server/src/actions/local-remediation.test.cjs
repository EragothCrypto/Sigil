const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {outputFiles:[bundle]}=buildSync({entryPoints:[__dirname+'/local-remediation.ts'],bundle:true,
  platform:'node',format:'cjs',packages:'external',write:false});
const mod={exports:{}};
new Function('module','require',bundle.text)(mod,require);
const {createLocalRemediationSession}=mod.exports;

const word=n=>'0x'+n.toString(16).padStart(64,'0'), addr=d=>'0x'+d.repeat(40);
const genesis=word(123n), wallet={chain:'eip155:31337',signer:addr('1')};
const scope={chain:wallet.chain,owner:wallet.signer,spender:addr('2'),token:'0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  allowanceRaw:'5',observed:{number:'10',hash:word(10n)}};
const fingerprint='0xd0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23';
function fixture() {
  let allowed=true, now=1800000000000, allowance=5n, count=0, receipt=null, pause=null;
  const priors=[];
  const state=createLocalRemediationSession({kind:'weth',scope,genesis,reader:{
    read:async(_owner,_spender,prior)=>{count++;priors.push(prior);if (pause) await pause;return {genesis,anchor:{number:'14',hash:word(14n)},previousCanonical:true,
      wethCodeHash:fingerprint,ownerHasCode:false,allowance:word(allowance)};},
    receipt:async()=>receipt,
  }},()=>allowed,()=>now);
  return {state,priors,reads:()=>count,disable:()=>{allowed=false;},elapsed:ms=>{now+=ms;},
    block:p=>{pause=p;},change:value=>{allowance=value;},admit:r=>{receipt=r;}};
}

test('only a distinct explicit handoff rereads state and discloses a one-use wallet request',async()=>{
  const f=fixture(), {state}=f;
  const first=await state.prepare(wallet);
  assert.equal(first.outcome,'review');
  assert.equal(first.payload,undefined);
  assert.equal(f.reads(),1);
  assert.equal((await state.verify(first.id,word(1n))).outcome,'refresh_required');
  f.change(3n);
  assert.equal((await state.handoff(first.id,wallet)).outcome,'refresh_required');
  f.change(5n);
  const sent=await state.handoff(first.id,wallet);
  assert.equal(sent.outcome,'wallet_request');
  assert.equal(sent.payload.from,wallet.signer);
  assert.equal(f.reads(),3);
  assert.deepEqual(f.priors.map(prior=>prior.number),['10','14','14']);
  assert.equal((await state.handoff(first.id,wallet)).outcome,'refresh_required');
  assert.equal((await state.prepare(wallet)).outcome,'busy');
  const hash=word(20n);
  assert.equal((await state.verify(first.id,hash)).outcome,'pending');
  assert.equal((await state.verify(first.id,word(21n))).outcome,'refresh_required');
  f.admit({genesis,status:'finalized',hash,anchor:{number:'15',hash:word(15n)},payload:sent.payload});
  assert.equal((await state.verify(first.id,hash)).outcome,'unavailable','pre-inclusion state never confirms');
});

test('expiry and disabling while the fresh state read is in flight prevent any wallet handoff',async()=>{
  const gated=fixture(), first=await gated.state.prepare(wallet);
  gated.elapsed(60_000);
  assert.equal((await gated.state.handoff(first.id,wallet)).outcome,'refresh_required');
  assert.equal(gated.reads(),1);
  const f=fixture(), review=await f.state.prepare(wallet);
  let complete;
  f.block(new Promise(resolve=>{complete=resolve;}));
  const handoff=f.state.handoff(review.id,wallet);
  assert.equal((await f.state.handoff(review.id,wallet)).outcome,'busy');
  f.disable();complete();
  assert.equal((await handoff).outcome,'disabled');
  assert.equal(f.state.context(),null);
});
