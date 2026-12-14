import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {analysisFixture,resultId} from './web-result-fixtures.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const narrowRelease=process.argv.includes('--narrow-release');
const requireApi=createRequire(new URL('../artifacts/api-server/package.json',import.meta.url));
const express=requireApi('express');
const output=new URL('../tmp/p19-browser/',import.meta.url);
const first='A1TMhSGzQxMr1TboBKtgixKz1sS6REASMxPo1qsyTSJd';
const second='11111111111111111111111111111111';
const account='So11111111111111111111111111111111111111112';
const delegate='Vote111111111111111111111111111111111111111';
const legacy='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const token2022='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const scanPath='/api/sigil/monitor/v2/solana/scan';
const amount='18446744073709551615';

function fixture(input,partial) {
  const {wallet,cluster}=input;
  return {reportVersion:'solana-manual-v1',wallet,cluster,generatedAt:new Date().toISOString(),
    status:partial?'partial':'review',commitment:'finalized',slotRange:{min:100,max:101},
    accountsChecked:partial?0:1,coverage:[
      {program:legacy,status:'complete',slot:100,accountCount:partial?0:1,reason:'supported_scope_checked'},
      {program:token2022,status:partial?'unsupported':'complete',slot:101,accountCount:partial?1:0,
        reason:partial?'token2022_semantics_unsupported':'no_token2022_accounts_returned'},
    ],delegates:partial?[]:[{account,mint:account,delegate,program:legacy,slot:100,state:'initialized',
      balanceRaw:amount,delegatedRaw:amount,spendableRaw:amount,reviewReason:'ordinary_delegate_review'}],
    limitations:['Synthetic browser acceptance fixture; not live evidence.']};
}

await mkdir(output,{recursive:true});
const app=express();
const web=new URL('../artifacts/sigil/dist/public/',import.meta.url);
app.use(requireApi('helmet')());
app.use(express.static(fileURLToPath(web)));
app.get(['/','/solana','/settings/cloud','/analysis/:id'],(_req,res)=>res.sendFile(fileURLToPath(new URL('index.html',web))));
const server=await new Promise((resolve,reject)=>{
  const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
  listener.once('error',reject);
});
const url=`http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser=await chromium.launch({channel:'chrome',headless:true});
  for(const width of [1440,390,320]) {
    const producer=await browser.newContext({viewport:{width,height:900},acceptDownloads:true});
    const consumer=await browser.newContext({viewport:{width,height:900}});
    const page=await producer.newPage();
    const reader=await consumer.newPage();
    const errors=[];
    for (const tab of [page,reader]) tab.on('pageerror',error=>errors.push(error.message));
    let partial=false, scans=0;
    await producer.route('**/*',route=>{
      const target=new URL(route.request().url());
      if(target.origin!==url) return route.abort();
      if(narrowRelease && target.pathname==='/api/sigil/history' && target.searchParams.get('id')===resultId) {
        assert.equal(route.request().method(),'GET');
        return route.fulfill({json:analysisFixture});
      }
      if(target.pathname===scanPath) {
        scans++;
        return route.fulfill({json:fixture(route.request().postDataJSON(),partial)});
      }
      if(target.pathname.startsWith('/api/')) return route.abort();
      return route.continue();
    });
    const blocked=[];
    await consumer.route('**/*',route=>{
      const target=new URL(route.request().url());
      if(target.origin!==url||target.pathname.startsWith('/api/')||target.pathname.endsWith('solana-threat-registry-v1.json')) {
        blocked.push(target);
        return route.abort();
      }
      return route.continue();
    });
    if(narrowRelease) {
      await page.goto(url+'/');
      await page.getByRole('heading',{name:'Check a transaction or contract',exact:true}).waitFor();
      await page.goto(url+'/settings/cloud');
      await page.getByRole('heading',{name:'Signal lost',exact:true}).waitFor();
      assert.equal(await page.getByRole('heading',{name:'Cloud settings',exact:true}).count(),0);
      await page.goto(url+'/analysis/'+resultId+'?cached=1');
      await page.getByRole('region',{name:'Explanation'}).getByText(analysisFixture.summary,{exact:true}).waitFor();
      await page.getByRole('region',{name:'Decision'}).getByRole('heading',{name:'Next action'}).waitFor();
      for (const label of ['Risk Findings (0)','Analysis Limits (1)','Observations (1)','Supporting Evidence (1)']) {
        await page.locator('summary').getByText(label,{exact:true}).waitFor();
      }
      await page.getByText('Observations (1)',{exact:true}).click();
      const observation=page.locator('li').filter({hasText:'Synthetic decoded intent and reported state; not execution effects.'});
      await observation.waitFor();
      await observation.getByText('Recorded evidence',{exact:true}).click();
      await page.getByText('Raw amount: 500000000',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    }
    await page.goto(url+'/solana');
    const address=page.getByLabel('Public wallet address');
    const result=page.getByRole('region',{name:'Solana check result'});
    const downloadButton=page.getByRole('button',{name:'Download this report',exact:true});
    assert.equal(await downloadButton.count(),0);
    async function scan(wallet) {
      if(!await address.isVisible()) await page.getByText('Check input',{exact:true}).click();
      await address.fill(wallet);
      await page.getByRole('button',{name:'Check wallet',exact:true}).click();
      await result.getByText(wallet,{exact:true}).waitFor();
    }
    async function download() {
      const pending=page.waitForEvent('download');
      await downloadButton.click();
      const received=await pending;
      assert.equal(received.suggestedFilename(),'sigil-solana-evidence-v1.json');
      return readFile(await received.path());
    }
    await scan(first);
    await scan(second);
    const hit=await download();
    const parsed=JSON.parse(hit);
    assert.equal(parsed.report.wallet,second);
    assert.equal(parsed.report.delegates[0].spendableRaw,amount);
    assert.ok(!hit.includes(first));
    assert.deepEqual(Object.keys(parsed),['version','source','report']);

    partial=true;
    await scan(second);
    const gap=await download();
    assert.equal(JSON.parse(gap).report.status,'partial');
    assert.equal(scans,3);
    await page.getByRole('button',{name:'Review example',exact:true}).click();
    if(narrowRelease) {
      assert.equal(await page.getByText('Explain this permission',{exact:true}).count(),0);
      assert.equal(await result.getByRole('button',{name:/prepare|sign|revoke/i}).count(),0);
    }
    const example=await download();
    assert.equal(JSON.parse(example).source,'synthetic_example');
    assert.equal(scans,3);

    await reader.goto(url+'/solana');
    assert.ok(blocked.every(target=>target.origin==='https://fonts.googleapis.com'&&target.pathname==='/css2'),
      'Only the existing font stylesheets may be blocked during initial page load');
    blocked.length=0;
    const storageBefore=await reader.evaluate(()=>JSON.stringify(localStorage));
    const requestsAfterLoad=[];
    reader.on('request',req=>{
      if(req.method()!=='GET'||req.url()!==url+'/favicon.svg') requestsAfterLoad.push(req.url());
    });
    await reader.getByText('Open a saved Solana report',{exact:true}).click();
    const input=reader.getByLabel('Solana report file');
    const opened=reader.getByRole('region',{name:'Opened Solana report'});
    const open=buffer=>input.setInputFiles({name:'report.json',mimeType:'application/json',buffer});
    await open(hit);
    await opened.getByRole('heading',{name:'Delegate permission recorded'}).waitFor();
    await opened.getByText(/Unverified file/).waitFor();
    await opened.getByText(second,{exact:true}).waitFor();
    await opened.getByText('Recorded delegate permissions (1)',{exact:true}).click();
    await opened.getByText('Raw spendable bound',{exact:true}).waitFor();
    assert.equal(await opened.getByText(amount,{exact:true}).count(),3);
    await opened.getByText('Recorded evidence and limits',{exact:true}).click();
    assert.match(await opened.locator('pre').innerText(),new RegExp(amount));
    await opened.getByText('Recorded evidence and limits',{exact:true}).click();
    assert.equal(await reader.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await reader.evaluate(()=>scrollTo(0,0));
    await reader.screenshot({path:fileURLToPath(new URL(`p19-hit-${width}.png`,output)),fullPage:true});

    await open(gap);
    await opened.getByRole('heading',{name:'Incomplete check'}).waitFor();
    await opened.getByText('Token-2022: unsupported',{exact:true}).waitFor();
    await opened.getByText(/Missing checks do not establish absence/).waitFor();
    assert.equal(await opened.getByText(/No ordinary delegates found/).count(),0);
    await open(example);
    await opened.getByText('Synthetic example, not a live scan.').waitFor();
    const invalid=JSON.parse(gap);
    invalid.report.status='no_delegates_found';
    await open(Buffer.from(JSON.stringify(invalid)));
    await reader.getByRole('alert').getByText(/File could not be opened/).waitFor();
    assert.equal(await opened.count(),0);
    await open(hit);
    await opened.getByRole('button',{name:'Close opened report'}).click();
    assert.equal(await opened.count(),0);
    assert.equal(await reader.getByRole('region',{name:'Solana check result'}).count(),0);
    assert.equal(await reader.evaluate(()=>JSON.stringify(localStorage)),storageBefore);
    assert.deepEqual(requestsAfterLoad,[]);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(errors,[]);
    console.log(`P19 ${width}px: selected report, exact evidence, partial, synthetic labeling, invalid file, no upload or persistence passed.${
      narrowRelease?' Narrow candidate: scanner home, no Cloud Settings or wallet-action buttons.':''}`);
    await Promise.all([producer.close(),consumer.close()]);
  }
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
