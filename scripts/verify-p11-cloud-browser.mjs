import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const app = new URL('../artifacts/sigil/', import.meta.url);
const appRequire = createRequire(new URL('package.json', app));
const {createServer} = await import(pathToFileURL(appRequire.resolve('vite')).href);
const {chromium} = createRequire(import.meta.url)('playwright');
const output = new URL('../tmp/p11-browser/', import.meta.url);
const enabled = !process.argv.includes('--disabled');
const assistant = process.argv.includes('--assistant');
const entitlements = process.argv.includes('--entitlements');
const server = await createServer({
  configFile: fileURLToPath(new URL('vite.config.ts', app)), envDir: false,
  define: {'import.meta.env.VITE_SIGIL_STAGING_CLOUD': JSON.stringify(String(enabled)),
    'import.meta.env.VITE_SIGIL_LOCAL_ASSISTANT':JSON.stringify(String(assistant))},
  server: {host: '127.0.0.1', port: 5187, strictPort: false, open: false},
});
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0].replace(/\/$/, '');
  console.log(`P11 local browser fixture: ${origin}/settings/cloud`);
  await mkdir(output, {recursive: true});
  browser = await chromium.launch({channel: 'chrome', headless: true});
  for (const width of enabled ? [1440, 390, 320] : [1440]) {
    const page = await browser.newPage({viewport: {width, height: 900}, acceptDownloads: true});
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const entries = [1, 2].map(i => ({
      id: String(i), network: 'mainnet', kind: 'wallet',
      address: '0x' + String(i).padStart(40, '0'), label: i === 1 ? 'Selected local' : 'Keep local',
    }));
    const storageKey = 'sigil.addressWatchlist.v1';
    await page.addInitScript(([key, records]) => localStorage.setItem(key, JSON.stringify(records)), [storageKey, entries]);
    let mode = 'ready';
    let imports = 0;
    let networkCalls = 0;
    let historyCalls = 0;
    let inboxCalls = 0;
    let inboxEnabled = false;
    let inboxAcknowledged = false;
    let historyUnavailable = false;
    let watches = [];
    let watchOrder = 'recent';
    let imported;
    let eraseBody;
    let dfxCapability = false;
    let dfxConsent = false;
    let dfxHistory = false;
    let dfxLatest = null;
    let dfxCalls = 0;
    let dfxCase = 'current_position';
    let evmCapability=false;
    let evmCase='match';
    let evmCalls=0;
    let quotaMode='off';
    let quotaCalls=0;
    const csrf = 'c'.repeat(43);
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/cloud/api/')) return route.continue();
      networkCalls++;
      const path = url.pathname.slice('/cloud/api'.length);
      if (mode === 'offline') return route.fulfill({status: 503, json: {error: 'cloud_unavailable'}});
      if (mode === 'signed-out') return route.fulfill({status: 401, json: {error: 'cloud_session_required'}});
      if (path === '/session') return route.fulfill({json: {csrfToken: csrf, expiresAt: Date.now() + 60000, consentVersion: 'cloud-watch-v1'}});
      if (request.method() !== 'GET') assert.equal(request.headers()['x-sigil-csrf'], csrf);
      if (path === '/preferences') {
        if (request.method() === 'PATCH') {
          assert.deepEqual(request.postDataJSON(), {watchOrder: 'label'});
          watchOrder = 'label';
        }
        return route.fulfill({json: {preferences: {watchOrder}}});
      }
      if (path === '/monitoring') return route.fulfill({json: {mode: 'synthetic_pilot', privateInbox: true,
        ...(quotaMode!=='off' ? {localEntitlements:'local-entitlements-v1'} : {}),
        ...(dfxCapability ? {protocolExposure:'drift-dfx'} : {}),
        ...(evmCapability ? {evmPermissions:'local_staging_v1'} : {}),
        health: {worker: 'stale', sources: [{cluster: 'devnet', state: 'degraded'}]}, watches: watches.map(watch => ({
        watchId: watch.id, state: 'degraded', lastSuccessAt: '2026-11-24T09:00:00.000Z', nextDueAt: null,
      }))}});
      if (path === '/entitlements') {
        assert.notEqual(quotaMode,'off');
        assert.equal(request.method(),'GET');
        quotaCalls++;
        if (quotaMode==='offline') return route.fulfill({status:503,json:{error:'cloud_unavailable'}});
        return route.fulfill({json:{version:'local-entitlements-v1',state:'ready',tier:'compact_test',walletLimit:3,intervalHours:48}});
      }
      const evmWatch=watches.find(w=>w.label==='Synthetic EVM fixture');
      if (evmWatch && path===`/monitoring/watches/${evmWatch.id}/evm-permissions`) {
        assert.equal(evmCapability,true);
        assert.equal(request.method(),'GET');
        evmCalls++;
        if(evmCase==='unavailable') return route.fulfill({status:503,json:{error:'cloud_unavailable'}});
        const noMatch=evmCase==='no_match', changed=evmCase==='changed';
        return route.fulfill({json:{version:'cloud-evm-watch-v1',watchId:evmWatch.id,state:evmCase==='paused'?'paused':noMatch?'current':'degraded',
          capturedAt:new Date().toISOString(),fresh:evmCase!=='old',
          latest:{version:'evm-permissions-v2',chain:'eip155:1',status:noMatch?'no_match':'review',
            anchor:{number:evmCase==='paused'?'26571051':changed?'26571050':'26571048',
              hash:'0x'+(evmCase==='paused'?'c':changed?'b':'a').repeat(64),finality:'finalized'},
            discovery:{coverage:noMatch?'bounded':'partial',windows:[]},items:evmCase==='contradictory'?[{
              kind:'erc20',token:'0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',spender:'0x'+'b'.repeat(40),
              state:'zero',allowanceRaw:'5',
            }]:[],proxy:null,
            incident:{outcome:noMatch?'no_matching_permission':'verified_match',allowanceRaw:noMatch?'0':changed?'8':'5'}}}});
      }
      const dfxPath = `/monitoring/watches/${watches[0]?.id}/protocols/drift-dfx`;
      if (path === dfxPath || path === dfxPath+'/capture' || path === dfxPath+'/export') {
        dfxCalls++;
        assert.equal(dfxCapability,true);
        assert.equal(watches[0].chain,'solana:mainnet-beta');
        const watchId = watches[0].id;
        if(path === dfxPath && request.method()==='PATCH'){
          const {enabled,includeHistory}=request.postDataJSON();
          dfxConsent=enabled;dfxHistory=includeHistory;dfxLatest=null;
          return route.fulfill({status:204});
        }
        if(path === dfxPath+'/capture'){
          assert.equal(dfxConsent,true);
          assert.deepEqual(request.postDataJSON(),{});
          const state = dfxCase === 'history' ? 'no_match' : dfxCase;
          if(state !== 'incomplete') dfxLatest={
            version:'dfx-held-v1',state,accountSlot:475850001,deploymentSlot:451496928,
            capturedAt:new Date().toISOString(),balanceRaw:state==='current_position'?'1234567':'0',
            frozenRaw:state==='restricted_position'?'1000000':'0',accountCount:state==='no_match'?0:1,
            historyCoverage:dfxHistory?'partial':'not_requested',
            history:dfxCase==='history' ? [{signature:'2'.repeat(86),slot:475850000,invocation:'inner'}] : [],
          };
          return route.fulfill({json:{stored:state!=='incomplete',report:{reportVersion:'solana-dfx-report-v1',current:{state}}}});
        }
        if(path === dfxPath+'/export') return route.fulfill({json:{version:'cloud-dfx-archive-v1',watchId,items:dfxLatest?[dfxLatest]:[]},
          headers:{'content-disposition':'attachment; filename="sigil-dfx-export.json"'}});
        return route.fulfill({json:{watchId,optedIn:dfxConsent,includeHistory:dfxHistory,latestFresh:!!dfxLatest,latest:dfxLatest}});
      }
      if (path === `/monitoring/watches/${watches[0]?.id}`) {
        historyCalls++;
        if (historyUnavailable) return route.fulfill({status: 503, json: {error: 'cloud_unavailable'}});
        const observed = {cluster: 'devnet', ruleId: 'synthetic-rule', revision: '1', version: '1'};
        return route.fulfill({json: {watchId: watches[0].id,
          snapshot: {capturedAt: '2026-11-24T09:00:00+00:00', legacySlot: '100', token2022Slot: '101', fresh: false},
          current: [{...observed, state: 'needs_recheck', status: null}], currentTruncated: false,
          history: [{...observed, status: 'matched', evaluatedAt: '2026-11-24T09:00:00+00:00'}], historyTruncated: false}});
      }
      if (path === `/monitoring/watches/${watches[0]?.id}/export`) {
        assert.equal(request.method(), 'POST');
        const {section, cursor} = request.postDataJSON();
        assert.equal(section, 'snapshots');
        assert.ok(cursor === null || cursor.fence === '5');
        return route.fulfill({json: {version: 'cloud-monitor-export-v1', watchId: watches[0].id, section, items: [],
          nextCursor: cursor ? null : {fence: '5'}}, headers: {'content-disposition': 'attachment; filename="sigil-monitoring-export.json"'}});
      }
      if (path === `/monitoring/watches/${watches[0]?.id}/inbox`) {
        inboxCalls++;
        if (request.method() === 'PATCH') {
          const {optIn} = request.postDataJSON();
          assert.equal(typeof optIn, 'boolean');
          inboxEnabled = optIn;
          return route.fulfill({status: 204});
        }
        return route.fulfill({json: {optedIn: inboxEnabled, truncated: false, items: inboxEnabled ? [{cluster: 'devnet',
          ruleId: 'synthetic-rule', version: '2', kind: 'match_changed', state: 'needs_recheck',
          observedAt: '2026-11-24T09:00:00+00:00', acknowledgedAt: inboxAcknowledged ? '2026-11-24T09:01:00+00:00' : null,
          rehearsalFailures: [{phase: 'initial', reason: 'unknown'}]},
          {cluster: 'devnet', ruleId: 'synthetic-rule', version: '1', kind: 'match_observed', state: 'historical',
            observedAt: '2026-11-24T08:00:00+00:00', acknowledgedAt: '2026-11-24T08:05:00+00:00'},
          {cluster: 'devnet', ruleId: 'other-rule', version: '1', kind: 'rule_retracted', state: 'historical',
            observedAt: '2026-11-24T07:00:00+00:00', acknowledgedAt: '2026-11-24T07:05:00+00:00'}] : []}});
      }
      if (path === `/monitoring/watches/${watches[0]?.id}/inbox/ack`) {
        assert.deepEqual(request.postDataJSON(), {cluster: 'devnet', ruleId: 'synthetic-rule', version: '2'});
        inboxAcknowledged = true;
        return route.fulfill({status: 204});
      }
      if (path === `/monitoring/watches/${watches[0]?.id}/inbox/export`) {
        assert.equal(request.method(), 'POST');
        assert.equal(inboxEnabled, true);
        const nextCursor = {cluster: 'devnet', ruleId: 'synthetic-rule', version: '1'};
        const {cursor} = request.postDataJSON();
        assert.deepEqual(cursor, cursor === null ? null : nextCursor);
        return route.fulfill({json: {version: 'cloud-inbox-export-v1', watchId: watches[0].id,
          optedInAt: '2026-11-24T09:00:00+00:00', items: [], nextCursor: cursor ? null : nextCursor},
          headers: {'content-disposition': 'attachment; filename="sigil-inbox-export.json"'}});
      }
      if (path === '/watches' && request.method() === 'GET') return route.fulfill({json: {watches}});
      if (path === '/watches/import') {
        imports++;
        imported = request.postDataJSON();
        watches = imported.watches.map(watch => ({...watch, id: 'e07d365e-fcc0-4b04-889b-74a268bdc0e1',
          consentVersion: 'cloud-watch-v1', consentedAt: '2026-11-24T09:00:00.000Z'}));
        return route.fulfill({json: {watches}});
      }
      if (path === `/watches/${watches[0]?.id}` && request.method() === 'PATCH') {
        watches[0] = {...watches[0], ...request.postDataJSON()};
        return route.fulfill({json: {watch: watches[0]}});
      }
      if (path === `/watches/${watches[0]?.id}` && request.method() === 'DELETE') {
        watches = [];
        return route.fulfill({status: 204});
      }
      if (path === '/export') return route.fulfill({json: {watches}, headers: {'content-disposition': 'attachment; filename="sigil-cloud-export.json"'}});
      if (path === '/account/erase') {
        eraseBody = request.postDataJSON();
        mode = 'signed-out';
        return route.fulfill({status: 204});
      }
      throw new Error(`Unexpected fixture request: ${path}`);
    });
    await page.goto(`${origin}/settings/cloud`);
    const heading = page.getByRole('heading', {name: 'Cloud settings', exact: true});
    if (!enabled) {
      await page.getByRole('heading', {name: 'Signal lost', exact: true}).waitFor();
      assert.equal(await heading.count(), 0);
      assert.equal(networkCalls, 0);
      await page.close();
      console.log('P11 disabled route performs no private calls.');
      continue;
    }
    await heading.waitFor();
    await page.getByText('No watches stored in this account.').waitFor();
    await page.getByRole('combobox', {name: 'Cloud watch order'}).selectOption('label');
    await page.getByText('Cloud watch order saved.', {exact: true}).waitFor();
    assert.equal(imports, 0);
    const importPanel = page.getByRole('heading', {name: 'Import from this device'}).locator('..');
    const importButton = importPanel.getByRole('button', {name: 'Import selected'});
    assert.equal(await importButton.isDisabled(), true);
    await importPanel.getByRole('checkbox', {name: /Selected local/}).check();
    assert.equal(await importButton.isDisabled(), true);
    await importPanel.getByRole('checkbox', {name: /Store these public addresses/}).check();
    await importPanel.getByRole('checkbox', {name: /Keep local/}).check();
    assert.equal(await importButton.isDisabled(), true, 'selection change invalidates confirmation');
    await importPanel.getByRole('checkbox', {name: /Keep local/}).uncheck();
    await importPanel.getByRole('checkbox', {name: /Store these public addresses/}).check();
    await importButton.click();
    await page.getByRole('button', {name: 'Remove Selected local from cloud'}).waitFor();
    assert.equal(imports, 1);
    assert.deepEqual(imported, {consent: {version: 'cloud-watch-v1', affirmed: true},
      watches: [{address: entries[0].address, chain: 'eip155:1', label: 'Selected local'}]});
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey), entries);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({path: fileURLToPath(new URL(`settings-${width}.png`, output)), fullPage: true});
    await page.getByRole('button', {name: 'Rename Selected local', exact: true}).click();
    await page.getByRole('textbox', {name: 'Cloud label'}).fill('Renamed only in the cloud');
    await page.getByRole('button', {name: 'Save label'}).click();
    await page.getByRole('button', {name: 'Remove Renamed only in the cloud from cloud'}).click();
    await page.getByText('No watches stored in this account.').waitFor();
    const addPanel = page.getByRole('heading', {name: 'Add a public address'}).locator('..');
    await addPanel.getByRole('combobox').selectOption('solana:devnet');
    await addPanel.getByLabel('Label', {exact: true}).fill('Synthetic devnet');
    await addPanel.getByLabel('Public address', {exact: true}).fill('11111111111111111111111111111111');
    await addPanel.getByRole('checkbox').check();
    await addPanel.getByRole('button', {name: 'Add cloud watch'}).click();
    await page.getByRole('button', {name: 'Remove Synthetic devnet from cloud'}).waitFor();
    assert.equal(imported.watches[0].chain, 'solana:devnet');
    await page.getByRole('button', {name: 'Refresh', exact: true}).click();
    await page.getByText('Check delayed or failed', {exact: true}).waitFor();
    await page.getByText('Last tick is out of date', {exact: true}).waitFor();
    await page.getByText('Read degraded', {exact: true}).waitFor();
    await page.getByText(/Last comparable scan:/).waitFor();
    assert.equal(inboxCalls, 0);
    await page.getByRole('button', {name: 'Show private inbox for Synthetic devnet'}).click();
    await page.getByRole('button', {name: 'Enable inbox', exact: true}).click();
    await page.getByText('Needs a fresh check', {exact: true}).waitFor();
    await page.getByText('Simulated delivery: Outcome unknown. No automatic retry.', {exact: true}).waitFor();
    await page.getByText('Rule retracted', {exact: true}).waitFor();
    const prior = page.getByText('Rule match observed', {exact: true});
    assert.equal(await prior.isVisible(), false);
    const historyToggle = page.getByText('1 earlier notice', {exact: true});
    await historyToggle.click();
    await prior.waitFor();
    await historyToggle.click();
    await prior.waitFor({state: 'hidden'});
    await page.getByRole('button', {name: 'Mark as read for synthetic-rule, version 2', exact: true}).click();
    await page.getByText('Marked as read.', {exact: true}).waitFor();
    await page.getByText('Needs a fresh check', {exact: true}).waitFor();
    await page.getByText('Simulated delivery: Outcome unknown. No automatic retry.', {exact: true}).waitFor();
    for (const [label, number] of [['Export inbox', 1], ['Next inbox page', 2]]) {
      const download = page.waitForEvent('download');
      await page.getByRole('button', {name: label, exact: true}).click();
      assert.equal((await download).suggestedFilename(), `sigil-inbox-${number}.json`);
    }
    await page.getByText('Inbox export downloaded.', {exact: true}).waitFor();
    await page.evaluate(() => window.scrollTo({top: 0, behavior: 'instant'}));
    await page.screenshot({path: fileURLToPath(new URL(`monitoring-inbox-${width}.png`, output)), fullPage: true});
    await page.getByRole('button', {name: 'Turn off inbox', exact: true}).click();
    await page.getByRole('button', {name: 'Enable inbox', exact: true}).waitFor();
    assert.equal(await page.getByText('Needs a fresh check', {exact: true}).count(), 0);
    assert.equal(historyCalls, 0);
    const showHistory = page.getByRole('button', {name: 'Show monitoring history for Synthetic devnet'});
    const hideHistory = page.getByRole('button', {name: 'Hide monitoring history for Synthetic devnet'});
    await showHistory.click();
    await page.getByText('Needs recheck: synthetic-rule (revision 1)', {exact: true}).waitFor();
    await page.getByText(/Rule matched for synthetic-rule/).waitFor();
    await page.getByText(/Synthetic pilot evidence, not live findings/).waitFor();
    assert.equal(historyCalls, 1);
    assert.equal(await hideHistory.getAttribute('aria-expanded'), 'true');
    for (const [label, number] of [['Snapshots',1], ['Next snapshots page',2]]) {
      const save = page.waitForEvent('download');
      await page.getByRole('button', {name: label, exact: true}).click();
      assert.equal((await save).suggestedFilename(), `sigil-monitor-snapshots-${number}.json`);
    }
    await page.getByText('Download complete. No more retained records in this section.').waitFor();
    await page.screenshot({path: fileURLToPath(new URL(`monitoring-history-${width}.png`, output)), fullPage: true});
    await hideHistory.click();
    historyUnavailable = true;
    await showHistory.click();
    await page.getByText('Monitoring history unavailable.', {exact: true}).waitFor();
    assert.equal(await page.getByText(/Rule matched for synthetic-rule/).count(), 0);
    dfxCapability=true;
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await page.getByText('Drift DFX is not supported on Devnet.',{exact:true}).waitFor();
    assert.equal(dfxCalls,0);
    dfxCapability=false;
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await page.getByText('Drift DFX is not supported on Devnet.',{exact:true}).waitFor({state:'hidden'});
    const savedDevnetFixture=watches[0];
    await page.getByRole('button',{name:'Remove Synthetic devnet from cloud'}).click();
    await page.getByText('No watches stored in this account.').waitFor();
    await addPanel.getByRole('combobox').selectOption('solana:mainnet-beta');
    await addPanel.getByLabel('Label',{exact:true}).fill('Synthetic DFX wallet');
    await addPanel.getByLabel('Public address',{exact:true}).fill('11111111111111111111111111111111');
    await addPanel.getByRole('checkbox').check();
    await addPanel.getByRole('button',{name:'Add cloud watch'}).click();
    await page.getByRole('button',{name:'Remove Synthetic DFX wallet from cloud'}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Show Drift DFX for Synthetic DFX wallet'}).count(),0);
    dfxCapability=true;
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await page.getByRole('button',{name:'Show Drift DFX for Synthetic DFX wallet'}).click();
    const dfx = page.getByRole('region',{name:'Drift DFX recovery position'});
    const optionalHistory = dfx.getByRole('checkbox',{name:'Include recent protocol activity'});
    await optionalHistory.waitFor();
    assert.equal(await optionalHistory.isChecked(),false);
    assert.equal(dfxCalls,1);
    await dfx.getByRole('button',{name:'Enable DFX check'}).click();
    const check = dfx.getByRole('button',{name:'Check DFX now'});
    await check.click();
    await dfx.getByText('Current DFX position observed',{exact:true}).waitFor();
    await dfx.getByText('1.234567 DFX',{exact:true}).waitFor();
    assert.match(await dfx.getByRole('link',{name:'Official Drift recovery notice'}).getAttribute('href'),/^https:\/\/www\.drift\.trade\//);
    await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
    await page.screenshot({path:fileURLToPath(new URL(`p14-dfx-${width}.png`,output)),fullPage:true});
    dfxCase='incomplete';
    await check.click();
    await dfx.getByText('Current DFX position not established. No new result was stored.',{exact:true}).waitFor();
    assert.equal(await dfx.getByText('Current DFX position observed',{exact:true}).count(),0);
    await dfx.getByText('Previous DFX evidence is not current',{exact:true}).waitFor();
    await optionalHistory.check();
    await dfx.getByRole('button',{name:'Save DFX scope'}).click();
    await check.waitFor();
    assert.equal(dfxHistory,true);
    dfxCase='history';
    await check.click();
    await dfx.getByText('Historical activity only',{exact:true}).waitFor();
    await dfx.getByText('History: partial.',{exact:true}).waitFor();
    await dfx.getByText('Recorded evidence',{exact:true}).click();
    await dfx.getByText(/Inner call at slot 475850000/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    dfxCase='restricted_position';
    await check.click();
    await dfx.getByText('Frozen DFX position observed',{exact:true}).waitFor();
    dfxCase='no_match';
    await check.click();
    await dfx.getByText('No directly held DFX in checked scope',{exact:true}).waitFor();
    const dfxDownload=page.waitForEvent('download');
    await dfx.getByRole('button',{name:'Export DFX',exact:true}).click();
    assert.equal((await dfxDownload).suggestedFilename(),'sigil-dfx-export.json');
    await dfx.getByRole('button',{name:'Turn off DFX'}).click();
    await dfx.getByRole('button',{name:'Enable DFX check'}).waitFor();
    assert.equal(await dfx.getByText('No directly held DFX in checked scope',{exact:true}).count(),0);
    console.log(`P14 DFX fixture: ${width}px capability off, consent, current/history/no-match/restricted/unavailable, export and opt-out passed.`);
    await page.getByRole('button',{name:'Remove Synthetic DFX wallet from cloud'}).click();
    await page.getByText('No watches stored in this account.').waitFor();
    await addPanel.getByRole('combobox').selectOption('eip155:1');
    await addPanel.getByLabel('Label',{exact:true}).fill('Synthetic EVM fixture');
    await addPanel.getByLabel('Public address',{exact:true}).fill('0x'+'7'.repeat(40));
    await addPanel.getByRole('checkbox').check();
    await addPanel.getByRole('button',{name:'Add cloud watch'}).click();
    await page.getByRole('button',{name:'Remove Synthetic EVM fixture from cloud'}).waitFor();
    const showEvm=page.getByRole('button',{name:'Show EVM permissions for Synthetic EVM fixture'});
    assert.equal(await showEvm.count(),0);
    evmCapability=true;
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await showEvm.click();
    const evm=page.getByRole('region',{name:'Ethereum permissions'});
    const refreshEvm=evm.getByRole('button',{name:'Refresh recorded evidence'});
    const warning=evm.getByText('Review the WETH allowance to the old Sushi router.',{exact:true});
    await warning.waitFor();
    if (assistant) {
      const beforeQuestions=networkCalls;
      await evm.getByText('Explain this permission',{exact:true}).click();
      await evm.getByRole('button',{name:'Why am I seeing this?'}).click();
      await evm.getByText(/historical incident.*does not establish/).waitFor();
      await evm.getByRole('link',{name:'Historical incident source'}).click();
      await evm.getByRole('link',{name:'Sushi incident report'}).waitFor();
      await evm.getByRole('button',{name:'What changed?'}).click();
      await evm.getByText(/one finalized permission observation/).waitFor();
      assert.equal(networkCalls,beforeQuestions);
    } else assert.equal(await evm.getByText('Explain this permission',{exact:true}).count(),0);
    const externalGuide=evm.getByRole('link',{name:'External revocation guide'});
    await externalGuide.waitFor();
    assert.equal(await externalGuide.getAttribute('href'),'https://revoke.cash/learn/approvals/how-to-revoke-token-approvals');
    if (!await evm.getByRole('link',{name:'Sushi incident report'}).isVisible()) {
      await evm.getByText('Recorded evidence',{exact:true}).click();
    }
    await evm.getByRole('link',{name:'Sushi incident report'}).waitFor();
    await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
    await page.screenshot({path:fileURLToPath(new URL(`${assistant?'p17':'p15'}-evm-${width}.png`,output)),fullPage:true});
    if (assistant) {
      evmCase='changed';
      await refreshEvm.click();
      await evm.getByText('Explain this permission',{exact:true}).click();
      await evm.getByRole('button',{name:'What changed?'}).click();
      await evm.getByText(/5 raw units at finalized block 26571048; 8 at block 26571050/).waitFor();
      await evm.getByRole('link',{name:'Finalized comparison'}).click();
      await evm.getByText('Old Sushi router: WETH allowance 5 raw units.',{exact:true}).waitFor();
    }
    evmCase='old';
    await refreshEvm.click();
    await evm.getByText('Previous evidence only. Current permissions are not established.',{exact:true}).waitFor();
    assert.equal(await warning.count(),0);
    assert.equal(await externalGuide.count(),0);
    if (assistant) {
      await evm.getByText('Explain this permission',{exact:true}).click();
      await evm.getByRole('button',{name:'What can this permission do?'}).click();
      await evm.getByText(/does not establish a current permission capability/).waitFor();
      evmCase='paused';
      await refreshEvm.click();
      await evm.getByText('26571051',{exact:true}).waitFor();
      await evm.getByText('Previous evidence only. Current permissions are not established.',{exact:true}).waitFor();
      assert.equal(await warning.count(),0,'paused view cannot claim a current permission despite fresh:true');
      evmCase='contradictory';
      await refreshEvm.click();
      await evm.getByText('EVM permissions unavailable.',{exact:true}).waitFor();
      assert.equal(await warning.count(),0,'invalid zero row cannot enter a fresh or previous observation');
    }
    evmCase='unavailable';
    await refreshEvm.click();
    await evm.getByText('EVM permissions unavailable.',{exact:true}).waitFor();
    assert.equal(await evm.getByText('Recorded evidence').count(),0);
    evmCase='no_match';
    await refreshEvm.click();
    await evm.getByText('No matching permission in the checked scope.',{exact:true}).waitFor();
    assert.equal(evmCalls,assistant?7:4);
    evmCapability=false;
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await showEvm.waitFor({state:'hidden'});
    console.log(`P15 EVM fixture: ${width}px flag, scoped positive/negative, stale, unavailable and rollback passed.`);
    if (entitlements) {
      assert.equal(quotaCalls,0);
      watches=[savedDevnetFixture,...watches];
      historyUnavailable=false;
      quotaMode='ready';
      await page.reload();
      const limits=page.getByRole('region',{name:'Local test limits'});
      await limits.getByText('48 hours',{exact:true}).waitFor();
      assert.equal(await limits.getByText(`${watches.length} / 3`,{exact:true}).count(),1);
      await page.screenshot({path:fileURLToPath(new URL(`p18-limits-${width}.png`,output)),fullPage:true});
      quotaMode='offline';
      await page.reload();
      await limits.getByText(/Limits unavailable/).waitFor();
      await page.getByRole('heading',{name:'Cloud watches'}).waitFor();
      await showHistory.click();
      await page.getByText(/Rule matched for synthetic-rule/).waitFor();
      quotaMode='off';
      await page.reload();
      await page.getByRole('heading',{name:'Cloud watches'}).waitFor();
      assert.equal(await limits.count(),0);
      assert.equal(quotaCalls,2);
      console.log(`P18 limits fixture: ${width}px ready, unavailable without evidence suppression, and flag rollback passed.`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey), entries);
    const exportPending = page.waitForEvent('download');
    await page.getByRole('button', {name: 'Export cloud data'}).click();
    assert.equal((await exportPending).suggestedFilename(), 'sigil-cloud-export.json');
    const erase = page.getByRole('button', {name: 'Delete cloud account'});
    assert.equal(await erase.isDisabled(), true);
    await page.getByRole('checkbox', {name: /Confirm permanent deletion/}).check();
    await erase.click();
    await page.getByRole('button', {name: 'Sign in to cloud'}).waitFor();
    assert.deepEqual(eraseBody, {confirmation: 'erase-cloud-account-v1'});
    assert.equal(await page.getByRole('button', {name: /Remove .* from cloud/}).count(), 0);
    mode = 'offline';
    await page.reload();
    await page.getByRole('heading', {name: 'Cloud unavailable'}).waitFor();
    assert.equal(await page.getByRole('heading', {name: 'Cloud watches'}).count(), 0);
    assert.deepEqual(errors, []);
    console.log(`P11 synthetic browser: ${width}px consent reset, private export, erasure and unavailable state passed.`);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
