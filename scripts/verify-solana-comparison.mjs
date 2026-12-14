import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir} from 'node:fs/promises';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {startSolanaDemoPreview} from './solana-demo-preview.mjs';

const require = createRequire(import.meta.url);
const {chromium} = require('playwright');
const output = new URL('../tmp/p09-browser/', import.meta.url);
const wallet = 'A1TMhSGzQxMr1TboBKtgixKz1sS6REASMxPo1qsyTSJd';
const account = 'So11111111111111111111111111111111111111112';
const delegate = 'Vote111111111111111111111111111111111111111';
const legacy = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const maxRaw = '18446744073709551615';
const assistant = process.argv.includes('--assistant');

function fixture(input, slot, allowance, complete = true, frozen = false, closeAuthority, mintStatus, freezeAuthority, tokenStatus, permanentDelegate) {
  return {
    reportVersion: 'solana-manual-v1', ...input, commitment: 'finalized',
    generatedAt: new Date().toISOString(), slotRange: {min: slot, max: slot + 1},
    status: allowance ? 'review' : 'partial', accountsChecked: allowance ? 1 : 0,
    coverage: [
      {program: legacy, status: complete ? 'complete' : 'partial',
        reason: complete ? 'supported_scope_checked' : 'token_account_not_established', slot, accountCount: allowance || !complete ? 1 : 0},
      {program: token2022, status: 'unsupported', reason: 'token2022_semantics_unsupported', slot: slot + 1, accountCount: 1},
    ],
    delegates: allowance ? [{
      account, mint: account, delegate, program: legacy, slot, state: frozen ? 'frozen' : 'initialized',
      balanceRaw: maxRaw, delegatedRaw: allowance, spendableRaw: frozen ? '0' : allowance,
      reviewReason: frozen ? 'frozen_account_review' : 'ordinary_delegate_review',
    }] : [],
    ...(closeAuthority !== undefined && {closeAuthorities: {version: 'legacy-close-v1',
      accounts: allowance ? [{account, mint: account, authority: closeAuthority}] : []}}),
    ...(mintStatus && {mintAuthorities: {version: 'legacy-mint-v1', status: mintStatus, slot: slot + 10,
      mints: mintStatus === 'complete' ? [{mint: account, mintAuthority: null, freezeAuthority}] : []}}),
    ...(tokenStatus && {token2022Authorities: {version: 'token2022-authority-v1', status: tokenStatus, accountSlot: slot + 1,
      mintSlot: tokenStatus === 'complete' ? slot + 2 : null,
      accounts: [{account: delegate, mint: wallet, closeAuthority: null, state: 'initialized', extensions: []}],
      mints: tokenStatus === 'complete' ? [{mint: wallet, mintAuthority: null, freezeAuthority: null, mintCloseAuthority: null,
        permanentDelegate, transferHookAuthority: null, transferHookProgram: null, extensions: ['PermanentDelegate']}] : []}}),
    limitations: ['Browser acceptance fixture. No live chain data.'],
  };
}

await mkdir(output, {recursive: true});
const {server, url} = await startSolanaDemoPreview();
let browser;
try {
  browser = await chromium.launch({channel: 'chrome', headless: true});
  for (const viewport of [{width: 1440, height: 1000}, {width: 390, height: 844}]) {
    const page = await browser.newPage({viewport, reducedMotion: 'reduce'});
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let result;
    let requests = 0;
    let lateResponse;
    let resolveDelayed;
    await page.route('**/api/sigil/monitor/v2/solana/scan', async route => {
      requests++;
      const input = route.request().postDataJSON();
      const [slot, allowance, complete, delayed, frozen, closeAuthority, mintStatus, freezeAuthority, tokenStatus, permanentDelegate] = result;
      const response = {status: slot === 0 ? 503 : 200, json: slot === 0 ? {} :
        fixture(input, slot, allowance, complete, frozen, closeAuthority, mintStatus, freezeAuthority, tokenStatus, permanentDelegate)};
      if (delayed) {
        lateResponse = async () => {
          await route.fulfill(response).catch(() => {});
        };
        resolveDelayed();
        return;
      }
      await route.fulfill(response);
    });

    const comparison = page.getByRole('region', {name: 'What changed?'});
    const input = page.getByLabel('Public wallet address');
    const cluster = page.getByLabel('Cluster');
    const submit = page.getByRole('button', {name: 'Check wallet', exact: true});
    async function openInput() {
      if (!await input.isVisible()) await page.getByText('Check input', {exact: true}).click();
    }
    async function scan(config, expected) {
      result = config;
      await openInput();
      await submit.click();
      if (expected) await comparison.getByText(expected).waitFor();
    }

    await page.goto(`${url}/solana`);
    assert.equal(requests, 0);
    await input.fill(wallet);
    await scan([100], /Baseline recorded at legacy SPL slot 100/);
    await scan([101, '250'], 'Newly observed delegate');
    await page.getByText('Last verified at finalized slot 101.',{exact:true}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Official revocation reference'}).getAttribute('href'),
      'https://solana.com/developers/docs/tokens/basics/revoke-delegate');
    await scan([102, maxRaw], 'Recorded delegated allowance changed');
    if (assistant) {
      await page.getByText('Explain this permission',{exact:true}).click();
      await page.getByRole('button',{name:'What changed?'}).click();
      await page.getByText(/Delegated allowance changed between finalized slots 101 and 102/).waitFor();
      await page.getByRole('link',{name:'Finalized comparison'}).click();
      await page.getByRole('button',{name:'What can this permission do?'}).click();
      await page.getByText(/ordinary transfer or non-native burn upper bound is 18446744073709551615/).waitFor();
    } else assert.equal(await page.getByText('Explain this permission',{exact:true}).count(),0);
    await comparison.getByText('Comparison evidence').press('Enter');
    await comparison.getByText(maxRaw, {exact: true}).first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
    await comparison.screenshot({path: fileURLToPath(new URL(`comparison-fixture-${viewport.width}.png`, output))});
    const threats = page.getByRole('region', {name: 'Reviewed threat timeline'});
    const refresh = threats.getByRole('button', {name: 'Check reviewed registry'});
    await refresh.click();
    await threats.getByText(/No reviewed registry entries/).waitFor();
    const reviewedAt = Date.now() - 1000;
    const reviewedFixture = {
      id: 'test-only', sequence: 1, cluster: 'devnet', policy: 'legacy-spl-delegate-v1', lifecycle: 'confirmed',
      severity: 'high', delegates: [account], title: 'Synthetic QA registry entry', reviewer: 'Automated test fixture',
      reviewedAt, validUntil: reviewedAt + 600000, sources: ['https://example.com/test-only'],
    };
    let registryResponse = {version: 1, revisions: [reviewedFixture]};
    await page.route('**/solana-threat-registry-v1.json', route => {
      assert.equal(route.request().method(), 'GET');
      assert.equal(new URL(route.request().url()).search, '');
      return route.fulfill({json: registryResponse});
    });
    await refresh.click();
    await threats.getByText(reviewedFixture.title, {exact: true}).click();
    await threats.getByText('No matching permission observed in the checked scope', {exact: true}).waitFor();
    registryResponse = {version: 1, revisions: [{...reviewedFixture, sequence: 2, delegates: [delegate]}]};
    await refresh.click();
    await threats.getByText(/Exposure observed · Synthetic QA registry entry/).waitFor();
    registryResponse = {version: 1, revisions: []};
    await refresh.click();
    await threats.getByText(/Registry unavailable/).waitFor();
    assert.equal(await threats.getByText('Matching permission observed', {exact: true}).isVisible(), false);
    registryResponse = {version: 1, revisions: [{...reviewedFixture, sequence: 3, lifecycle: 'retracted', delegates: []}]};
    await refresh.click();
    await threats.getByText(/Registry claim retracted · Synthetic QA registry entry/).waitFor();
    await page.unroute('**/solana-threat-registry-v1.json');
    await scan([103, null, false], /Comparison unavailable.*Complete legacy SPL coverage/);
    assert.equal(await comparison.getByText(/Delegate no longer observed/).count(), 0);
    await scan([0], /Comparison unavailable.*latest scan failed/);
    await scan([104], 'Delegate no longer observed in the checked scope');
    await comparison.getByText(/finalized slots 102 and 104/).waitFor();
    await scan([105], /No delegate, allowance or delegated account state changes observed/);

    const delayed = new Promise(resolve => {resolveDelayed = resolve;});
    await scan([106, '250', true, true]);
    await page.getByRole('button', {name: 'Checking wallet'}).waitFor();
    await delayed;
    assert.equal(typeof lateResponse, 'function');
    await page.getByRole('button', {name: 'Review example', exact: true}).click();
    await lateResponse();
    await page.getByText('Example data - not a live scan', {exact: true}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Official revocation reference'}).count(),0);
    if (assistant) {
      await page.getByText('Explain this permission',{exact:true}).click();
      await page.getByRole('button',{name:'Why am I seeing this?'}).click();
      await page.getByText('Example data is not evidence about a wallet.',{exact:true}).waitFor();
      assert.equal(await page.getByRole('link',{name:'Recorded permission evidence'}).count(),0);
    }
    assert.equal(await comparison.count(), 0);
    await scan([107], /Baseline recorded at legacy SPL slot 107/);

    await openInput();
    await cluster.selectOption('mainnet-beta');
    assert.equal(await comparison.count(), 0);
    await scan([108], /Baseline recorded at legacy SPL slot 108/);
    await openInput();
    await input.fill(account);
    await scan([109], /Baseline recorded at legacy SPL slot 109/);
    const beforeReload = requests;
    await page.reload();
    await input.waitFor();
    assert.equal(requests, beforeReload);
    assert.equal(await comparison.count(), 0);
    await input.fill(account);
    await cluster.selectOption('mainnet-beta');
    await scan([110], /Baseline recorded at legacy SPL slot 110/);
    await page.getByText('Local scan history', {exact: true}).click();
    const optIn = page.getByRole('checkbox', {name: 'Keep scan history in this browser'});
    assert.equal(await optIn.isChecked(), false);
    await optIn.check();
    await scan([111, '250'], 'Newly observed delegate');
    await page.getByText(/Legacy SPL slot 111$/, {exact: false}).waitFor();
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', {name: 'Export history'}).click();
    const download = await downloadEvent;
    const saved = await readFile(await download.path());
    assert.equal(JSON.parse(saved.toString()).entries.length, 1);

    await page.reload();
    await input.fill(account);
    await cluster.selectOption('mainnet-beta');
    await scan([112, maxRaw], 'Recorded delegated allowance changed');
    await comparison.getByText(/finalized slots 111 and 112/).waitFor();
    await page.getByText('Local scan history', {exact: true}).click();
    await page.getByText(/Legacy SPL slot 112$/, {exact: false}).waitFor();
    await page.getByLabel('Open history archive').setInputFiles({name: 'history.json', mimeType: 'application/json', buffer: saved});
    await page.getByText(/Unverified file contents/).waitFor();
    await page.getByRole('button', {name: 'Clear saved history'}).click();
    await page.getByRole('button', {name: 'Clear snapshots', exact: true}).click();
    await page.getByText('Saved snapshots cleared.').waitFor();
    await scan([113], /Baseline recorded at legacy SPL slot 113/);
    await page.getByText(/Legacy SPL slot 113$/, {exact: false}).waitFor();
    await optIn.uncheck();
    await page.reload();
    await page.getByText('Local scan history', {exact: true}).click();
    assert.equal(await optIn.isChecked(), false);
    await page.getByText('No retained snapshots.').waitFor();
    await input.fill(wallet);
    await scan([114, '250'], /Baseline recorded at legacy SPL slot 114/);
    await scan([115, '250', true, false, true], 'Token account state changed');
    await comparison.getByText('Account is now frozen. The recorded delegate remains present.', {exact: true}).waitFor();
    await scan([116, '100'], 'Recorded delegated allowance changed');
    await comparison.getByText(/Account is now initialized/).waitFor();
    await scan([117, '100', true, false, false, delegate], 'Both scans need legacy close-authority evidence to compare.');
    await scan([118, '100', true, false, false, null], 'Recorded close authority changed');
    await comparison.getByText('Latest: Token-account owner (default)', {exact: true}).waitFor();
    await scan([119, null, true, false, false, null], /accounts could not be matched across scans/);
    assert.equal(await comparison.getByText('Recorded close authority changed', {exact: true}).count(), 0);
    await scan([120, '100', true, false, false, null, 'complete', delegate], 'Newly observed delegate');
    await scan([121, '100', true, false, false, null, 'partial'], /Comparison needs complete mint evidence/);
    assert.equal(await comparison.getByText('Freeze authority changed', {exact: true}).count(), 0);
    await scan([122, '100', true, false, false, null, 'complete', null], 'Freeze authority changed');
    await comparison.getByText('Finalized mint slots 130 and 132.', {exact: true}).waitFor();
    const tokenPanel = page.getByRole('region', {name: 'Token-2022 authority configuration'});
    await scan([123, '100', true, false, false, null, undefined, undefined, 'complete', delegate], /No delegate, allowance/);
    await tokenPanel.getByText('Baseline recorded. Check again for changes.', {exact: true}).waitFor();
    await scan([124, '100', true, false, false, null, undefined, undefined, 'partial'], /No delegate, allowance/);
    await tokenPanel.getByText('Comparison unavailable. Previous baseline kept.', {exact: true}).waitFor();
    assert.equal(await tokenPanel.getByText('Permanent delegate changed', {exact: true}).count(), 0);
    await scan([125, '100', true, false, false, null, undefined, undefined, 'complete', null], /No delegate, allowance/);
    await tokenPanel.getByText(/Finalized account slots 124 and 126/).waitFor();
    await tokenPanel.getByText('Permanent delegate changed', {exact: true}).waitFor();
    await tokenPanel.getByText('Token-2022 recorded evidence', {exact: true}).click();
    await tokenPanel.screenshot({path: fileURLToPath(new URL(`token2022-${viewport.width}.png`, output))});
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`P09 fixture browser acceptance passed at ${viewport.width}px.`);
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
