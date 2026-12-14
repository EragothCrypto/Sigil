import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startLocalRemediation } from './local-remediation-server.mjs';

const api=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url));
const kit=api('@solana/kit'), token=api('@solana-program/token');
const {chromium}=createRequire(import.meta.url)('playwright');
const word=n=>'0x'+n.toString(16).padStart(64,'0'), addr=d=>'0x'+d.repeat(40);
const weth='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const fingerprint='0xd0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23';
const output=new URL('../../tmp/p16-browser/',import.meta.url);
await mkdir(output,{recursive:true});

async function fixture(kind) {
  let final=false, changed=false, enabled=true, observed, messageSha256;
  const control={finish(){final=true;changed=false;},change(){changed=true;},restore(){changed=false;},disable(){enabled=false;}};
  if(kind==='weth') {
    const genesis=word(123n), reference=word(18n);
    const scope={chain:'eip155:31337',owner:addr('1'),spender:addr('2'),token:weth,allowanceRaw:'5',
      observed:{number:'10',hash:word(10n)}};
    const config={kind,scope,genesis,reader:{
      read:async()=>({genesis,anchor:final?{number:'16',hash:word(16n)}:{number:'14',hash:word(14n)},previousCanonical:true,
        wethCodeHash:fingerprint,ownerHasCode:false,allowance:word(changed?4n:final?0n:5n)}),
      receipt:async hash=>final&&hash===reference?{genesis,hash,status:'finalized',anchor:{number:'15',hash:word(15n)},payload:observed}:null,
    }};
    return {config,control,wallet:{chain:scope.chain,signer:scope.owner,genesis},reference,enabled:()=>enabled,
      observe:request=>{assert.equal(request.payload.data,'0x095ea7b3'+scope.spender.slice(2).padStart(64,'0')+'0'.repeat(64));observed=request.payload;}};
  }
  const [owner,account,mint,delegate]=await Promise.all(Array.from({length:4},()=>kit.generateKeyPairSigner().then(s=>s.address)));
  const genesis=kit.getBase58Decoder().decode(new Uint8Array(32).fill(5));
  const reference=kit.getBase58Decoder().decode(new Uint8Array(64).fill(6));
  const code=Buffer.from('local-browser-synthetic-program');
  const policy={genesis,programSha256:createHash('sha256').update(code).digest('hex')};
  const scope={chain:'solana:localnet',owner,account,mint,delegate,delegatedRaw:'9',observedSlot:10};
  const config={kind,scope,policy,reader:{
    read:async()=>({genesis,slot:final?13:11,accounts:[
      {owner:token.TOKEN_PROGRAM_ADDRESS,executable:false,data:[Buffer.from(token.getTokenEncoder().encode({
        owner,mint,delegate:final?kit.none():kit.some(delegate),amount:0n,delegatedAmount:changed?7n:final?0n:9n,
        state:token.AccountState.Initialized,isNative:kit.none(),closeAuthority:kit.none(),
      })).toString('base64'),'base64']},
      {owner:'11111111111111111111111111111111',executable:false,data:['','base64']},
      {owner:'BPFLoader2111111111111111111111111111111111',executable:true,data:[code.toString('base64'),'base64']},
    ]}),
    latestBlockhash:async()=>({blockhash:genesis,lastValidBlockHeight:200}),
    receipt:async signature=>final&&signature===reference?{genesis,signature,status:'finalized',slot:12,signer:owner,instructions:observed,messageSha256}
      :{genesis,signature,status:'pending'},
  }};
  return {config,control,wallet:{chain:scope.chain,signer:owner,genesis},reference,enabled:()=>enabled,observe:request=>{
    const tx=kit.getTransactionDecoder().decode(Buffer.from(request.unsigned,'base64'));
    messageSha256=createHash('sha256').update(tx.messageBytes).digest('hex');
    assert.deepEqual(Object.keys(tx.signatures),[owner]);
    assert.equal(tx.signatures[owner],null);
    const message=kit.decompileTransactionMessage(kit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
    const [ix]=message.instructions;
    assert.equal(message.instructions.length,1);
    assert.equal(message.feePayer.address,owner);
    assert.deepEqual(ix.accounts.map(a=>[a.address,a.role]),[[account,1],[owner,3]]);
    observed=[{programAddress:ix.programAddress,data:Array.from(ix.data),accounts:[{address:account,role:1},{address:owner,role:2}]}];
  }};
}

const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  for(const kind of ['spl','weth'])for(const width of [1440,390]) {
    const f=await fixture(kind);
    const local=await startLocalRemediation(f.config,{enabled:f.enabled});
    const page=await browser.newPage({viewport:{width,height:800}});
    try {
      const {origin,launch}=local;
      const auth='Bearer '+new URL(launch).hash.slice(1);
      assert.equal((await fetch(origin+'/api/local-remediation/context')).status,403);
      assert.equal((await fetch(origin+'/api/local-remediation/context?probe=1',{headers:{authorization:auth}})).status,403);
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
      await page.addInitScript(({wallet,reference})=>{
        let context={...wallet};
        const requests=[];
        window.sigilLocalTestWallet={readContext:async finalized=>({...context,finalized}),requestRevocation:async request=>{
          if(request.genesis!==context.genesis || request.signer!==context.signer || !request.finalized) throw Error('wrong fixture binding');
          requests.push(request);return reference;
        }};
        window.p16BrowserFixture={requests,wrong:()=>{context.signer='not-the-owner';},restore:()=>{context={...wallet};}};
      },{wallet:f.wallet,reference:f.reference});
      const startResponse=page.waitForResponse(r=>r.url()===origin+'/api/local-remediation/start');
      await page.goto(launch);
      const {capability}=await (await startResponse).json();
      const sessionAuth='Bearer '+capability;
      for (const supplied of ['https://example.test',undefined]) {
        const reply=await fetch(origin+'/api/local-remediation/prepare',{method:'POST',
          headers:{authorization:sessionAuth,'Content-Type':'application/json',...(supplied?{origin:supplied}:{})},
          body:JSON.stringify({chain:f.wallet.chain,signer:f.wallet.signer})});
        assert.equal(reply.status,403);
      }
      const restart=await fetch(origin+'/api/local-remediation/start',{method:'POST',
        headers:{authorization:auth,origin,'Content-Type':'application/json'},body:'{}'});
      assert.equal(restart.status,403);
      assert.equal(new URL(page.url()).hash,'');
      const review=page.getByRole('button',{name:'Check permission again'});
      const handoff=page.getByRole('button',{name:'Open test wallet'});
      const verify=page.getByRole('button',{name:'Verify finalized state'});
      await review.waitFor();
      assert.equal(await handoff.count(),0);
      await page.evaluate(()=>window.p16BrowserFixture.wrong());
      await review.click();
      await page.getByText('Select the expected owner and exact local test network in your wallet.').waitFor();
      await page.evaluate(()=>window.p16BrowserFixture.restore());
      await review.click();
      await handoff.waitFor();
      assert.equal(await page.evaluate(()=>window.p16BrowserFixture.requests.length),0);
      f.control.change();
      await handoff.click();
      await page.getByText('The permission, signer or verification window changed. Check again.').waitFor();
      assert.equal(await page.evaluate(()=>window.p16BrowserFixture.requests.length),0);
      f.control.restore();
      await review.click();
      await handoff.click();
      await page.getByText('Wallet returned a transaction reference. Revocation is not verified.').waitFor();
      assert.equal(await verify.isVisible(),true);
      const [request]=await page.evaluate(()=>window.p16BrowserFixture.requests);
      f.observe(request);
      await verify.click();
      await page.getByText('Transaction not finalized. No revocation verified.').waitFor();
      f.control.finish();
      await verify.click();
      await page.getByText(/^Checked permission cleared at finalized /).waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.screenshot({path:fileURLToPath(new URL(`${kind}-${width}.png`,output))});
      f.control.disable();
      assert.equal((await fetch(origin+'/api/local-remediation/context',{headers:{authorization:sessionAuth}})).status,404);
      assert.equal((await fetch(origin+'/api/local-remediation/context',{headers:{authorization:sessionAuth}})).status,403);
      assert.equal((await fetch(origin)).status,404);
      console.log(`P16 synthetic wallet adapter ${kind} ${width}px: gated context, separate prompt, scope change, pending, finalized and rollback passed.`);
    } finally {await page.close();await local.close();}
  }
} finally {await browser.close();}
