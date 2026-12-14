import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startSolanaDemoPreview } from './solana-demo-preview.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const cluster = process.env.SIGIL_REGISTRY_CLUSTER ?? 'mainnet-beta';
const threatId = process.env.SIGIL_REGISTRY_THREAT_ID;
const positiveWallet = process.env.SIGIL_REGISTRY_POSITIVE_WALLET;
const negativeWallet = process.env.SIGIL_REGISTRY_NEGATIVE_WALLET ?? 'A1TMhSGzQxMr1TboBKtgixKz1sS6REASMxPo1qsyTSJd';
const allowEmpty = process.argv.includes('--allow-empty');
const isWallet = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
assert.ok(['mainnet-beta', 'devnet'].includes(cluster), 'Invalid cluster');
assert.ok(isWallet(negativeWallet), 'Invalid negative control wallet');
if (threatId || positiveWallet || !allowEmpty) {
  assert.ok(typeof threatId === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(threatId), 'Set the reviewed registry entry ID');
  assert.ok(isWallet(positiveWallet) && positiveWallet !== negativeWallet, 'Supply a distinct public positive control wallet');
}

const legacy = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const registryPath = '/solana-threat-registry-v1.json';
const scanPath = '/api/sigil/monitor/v2/solana/scan';
const {server, url} = await startSolanaDemoPreview();
let browser;
try {
  const built = await fetch(url + registryPath, {signal: AbortSignal.timeout(5000)});
  assert.equal(built.status, 200);
  const {version, revisions} = await built.json();
  assert.equal(version, 1);
  assert.ok(Array.isArray(revisions));
  const scoped = revisions.filter(revision => revision.cluster === cluster);
  const reviewed = scoped.find(revision => revision.id === threatId);
  if (scoped.length || threatId) {
    assert.ok(reviewed?.lifecycle === 'confirmed' && ['legacy-spl-delegate-v1', 'wallet-owner-v1'].includes(reviewed.policy), 'No confirmed reviewed entry for this test scope');
    assert.ok(reviewed.reviewedAt <= Date.now() && reviewed.validUntil > Date.now(), 'Review expired or not yet valid');
  }

  browser = await chromium.launch({channel: 'chrome', headless: true});
  for (const viewport of [{width: 1440, height: 1000}, {width: 390, height: 844}]) {
    const page = await browser.newPage({viewport});
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    async function check(wallet, match) {
      await page.goto(url + '/solana');
      await page.getByLabel('Public wallet address').fill(wallet);
      await page.getByLabel('Cluster', {exact: true}).selectOption(cluster);
      const read = page.waitForResponse(response => response.url() === url + scanPath, {timeout: 25000});
      await page.getByRole('button', {name: 'Check wallet', exact: true}).click();
      const response = await read;
      assert.equal(response.status(), 200);
      const report = await response.json();
      assert.equal(report.wallet, wallet);
      assert.equal(report.cluster, cluster);
      assert.equal(report.commitment, 'finalized');
      const coverage = report.coverage.find(c => c.program === legacy);
      if (reviewed?.policy === 'wallet-owner-v1') {
        assert.equal(report.walletOwner?.account, wallet);
        assert.equal(report.walletOwner.status, 'observed', 'Live owner metadata must be observed');
        assert.ok(Number.isSafeInteger(report.walletOwner.slot) && report.walletOwner.slot >= 0);
        assert.equal(wallet === reviewed.account && report.walletOwner.owner === reviewed.owner, match);
        if (!match) assert.notEqual(report.walletOwner.owner, reviewed.owner, 'Use a different-owner control');
      } else {
        assert.equal(coverage?.status, 'complete', 'Live read must establish complete legacy scope');
        assert.ok(Number.isSafeInteger(coverage.slot) && coverage.slot >= 0);
        assert.equal(report.closeAuthorities?.version, 'legacy-close-v1');
        assert.equal(report.closeAuthorities.accounts.length, coverage.accountCount);
        assert.equal(new Set(report.closeAuthorities.accounts.map(row => row.account)).size, coverage.accountCount);
      }
      const timeline = page.getByRole('region', {name: 'Reviewed threat timeline'});
      const refresh = timeline.getByRole('button', {name: 'Check reviewed registry'});
      const request = page.waitForRequest(r => new URL(r.url()).pathname === registryPath);
      await refresh.click();
      const catalogRequest = await request;
      assert.equal(catalogRequest.method(), 'GET');
      assert.equal(catalogRequest.url(), url + registryPath);
      if (!reviewed) {
        await timeline.getByText('No reviewed registry entries for this cluster. Exposure was not checked.', {exact: true}).waitFor();
      } else if (reviewed.policy === 'legacy-spl-delegate-v1') {
        const matches = report.delegates.filter(d => d.program === legacy && reviewed.delegates.includes(d.delegate));
        assert.equal(matches.length > 0, match);
        if (match) assert.ok(matches.some(d => d.state === 'initialized' && BigInt(d.spendableRaw) > 0n), 'Positive control needs a currently spendable grant');
        const detail = timeline.getByText(reviewed.title, {exact: true});
        await detail.click();
        const expected = match ? 'Matching permission observed' : 'No matching permission observed in the checked scope';
        await timeline.getByText(expected, {exact: true}).waitFor();
      } else {
        const expected = match ? 'Matching wallet owner observed' : 'No match for this incident’s account and owner';
        await timeline.getByText(expected, {exact: true}).waitFor();
        await timeline.getByText(reviewed.title, {exact: true}).click();
        if (match) await timeline.getByText(`Owner ${reviewed.owner}`, {exact: false}).waitFor();
      }
      console.log(JSON.stringify({width: viewport.width, cluster, slot: reviewed?.policy === 'wallet-owner-v1' ? report.walletOwner.slot : coverage.slot, legacyAccounts: coverage.accountCount,
        closeAuthorities: report.closeAuthorities.accounts.length,
        registry: reviewed ? match ? 'matched' : 'scoped_negative' : 'unchecked_empty'}));
      return {timeline, refresh, report};
    }

    const {timeline, refresh} = await check(negativeWallet, false);
    await page.route(url + registryPath, route => route.fulfill({status: 503, body: ''}));
    await refresh.click();
    await timeline.getByText('Registry unavailable. Current exposure could not be checked.', {exact: true}).waitFor();
    assert.equal(await timeline.getByText('No matching permission observed in the checked scope', {exact: true}).count(), 0);
    assert.equal(await timeline.getByText('Matching permission observed', {exact: true}).count(), 0);
    assert.equal(await timeline.getByText('No match for this incident’s account and owner', {exact: true}).count(), 0);
    await page.unroute(url + registryPath);
    if (reviewed) {
      const positive = await check(positiveWallet, true);
      if (reviewed.policy === 'wallet-owner-v1') {
        await page.route(url + scanPath, route => route.fulfill({json: {...positive.report,
          generatedAt: new Date().toISOString(),
          walletOwner: {status: 'unavailable', account: positiveWallet, owner: null, slot: null},
        }}));
        await page.getByText('Check input', {exact: true}).click();
        await page.getByRole('button', {name: 'Check wallet', exact: true}).click();
        await positive.timeline.getByText('Current exposure unknown', {exact: true}).waitFor();
        assert.equal(await positive.timeline.getByText('Matching wallet owner observed', {exact: true}).count(), 0);
        await positive.timeline.getByText(/Exposure observed ·/).waitFor();
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(reviewed ? 'Reviewed live registry controls passed.' : 'Live chain and empty-registry controls passed. Incident match and scoped negative: not run.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
