import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startLocalRemediation } from './local-remediation-server.mjs';

// The only signer here is the test wallet owned by the ephemeral Anvil node.
export async function verifyAnvilBrowserHandoff(config,rpc,mine,decision='approve') {
  const {chromium}=createRequire(import.meta.url)('playwright');
  const {scope,genesis}=config;
  const loopback=await startLocalRemediation(config,{enabled:()=>true});
  let browser;
  let submission;
  try {
    browser=await chromium.launch({channel:'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1100,height:800}});
    const walletPage=await browser.newPage();
    await walletPage.setContent('<title>Isolated Anvil test wallet</title><h1>Review local WETH revocation</h1>' +
      '<button type="button" id="approve">Approve test transaction</button><button type="button" id="cancel">Cancel request</button>');
    let answer;
    await walletPage.exposeFunction('p16WalletDecision',value=>answer?.(value));
    await walletPage.evaluate(()=>{
      document.getElementById('approve').onclick=()=>window.p16WalletDecision('approve');
      document.getElementById('cancel').onclick=()=>window.p16WalletDecision('cancel');
    });
    await page.route('**/*',route=>new URL(route.request().url()).origin===loopback.origin?route.continue():route.abort());
    async function walletContext(finalized) {
      assert.equal(await rpc('eth_chainId',[]),'0x7a69');
      const root=await rpc('eth_getBlockByNumber',['0x0',false]);
      assert.equal(root.hash,genesis);
      const [owner]=await rpc('eth_accounts',[]);
      assert.equal(owner.toLowerCase(),scope.owner);
      if (finalized) {
        const head=await rpc('eth_getBlockByNumber',['finalized',false]);
        const block=await rpc('eth_getBlockByNumber',['0x'+BigInt(finalized.number).toString(16),false]);
        assert.ok(BigInt(head.number)>=BigInt(finalized.number));
        assert.equal(block.hash,finalized.hash);
      }
      return {genesis,chain:scope.chain,signer:scope.owner,finalized};
    }
    await page.exposeFunction('p16FixtureContext',walletContext);
    let promptStarted;
    const prompt=new Promise(resolve=>{promptStarted=resolve;});
    await page.exposeFunction('p16FixtureWalletPrompt',async request=>{
      assert.equal(submission,undefined,'one wallet submission per explicit prompt');
      assert.ok(Date.now()<request.expiresAt);
      assert.deepEqual([request.genesis,request.chain,request.signer],[genesis,scope.chain,scope.owner]);
      await walletContext(request.finalized);
      const tx=request.payload;
      assert.deepEqual(tx,{chainId:31337,from:scope.owner,to:scope.token,value:'0x0',
        data:'0x095ea7b3'+scope.spender.slice(2).padStart(64,'0')+'0'.repeat(64)});
      const approval=new Promise(resolve=>{answer=resolve;});
      promptStarted();
      if (await approval!=='approve') throw Error('wallet_cancelled');
      const now=decision==='expired'?request.expiresAt:Date.now();
      if (now>=request.expiresAt) throw Error('wallet_request_expired');
      await walletContext(request.finalized);
      if (Date.now()>=request.expiresAt) throw Error('wallet_request_expired');
      submission=await rpc('eth_sendTransaction',[{...tx,chainId:'0x7a69',gas:'0x493e0'}]);
      return submission;
    });
    await page.addInitScript(()=>{
      window.sigilLocalTestWallet={readContext:window.p16FixtureContext,requestRevocation:window.p16FixtureWalletPrompt};
    });
    await page.goto(loopback.launch);
    await page.getByRole('button',{name:'Check permission again'}).click();
    assert.equal(submission,undefined);
    await page.getByRole('button',{name:'Open test wallet'}).click();
    await Promise.race([prompt,page.getByText('The wallet request did not complete. No revocation was verified.').waitFor()
      .then(()=>{throw Error('test wallet did not reach independent approval');})]);
    assert.equal(submission,undefined,'opening the wallet is not approval');
    await walletPage.getByRole('button',{name:decision==='cancel'?'Cancel request':'Approve test transaction'}).click();
    if(decision!=='approve') {
      await page.getByText('The wallet request did not complete. No revocation was verified.').waitFor();
      assert.equal(submission,undefined);
      console.log(`P16 Chrome + Anvil test wallet: ${decision} request did not submit.`);
      return;
    }
    await page.getByRole('button',{name:'Verify finalized state'}).click();
    await page.getByText('Transaction not finalized. No revocation verified.').waitFor();
    await mine();
    await page.getByRole('button',{name:'Verify finalized state'}).click();
    await page.getByText(/^Checked permission cleared at finalized block/).waitFor();
    console.log('P16 Chrome + Anvil: one explicit wallet request, matching finalized receipt and independent allowance zero.');
    return submission;
  } finally {await browser?.close();await loopback.close();}
}
