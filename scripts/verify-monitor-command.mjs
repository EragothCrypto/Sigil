import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {startSolanaDemoPreview} from './solana-demo-preview.mjs';
import {analysisFixture} from './web-result-fixtures.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const output = new URL('../tmp/p10-browser/', import.meta.url);
const enabled = !process.argv.includes('--legacy-home');
const accessibility = enabled && process.argv.includes('--accessibility');
const wallet = 'HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ';
const owner = 'Vote111111111111111111111111111111111111111';
const {server, url} = await startSolanaDemoPreview();
let browser;
let zoomProfile;
const axePath = process.env.SIGIL_AXE_PATH ?? fileURLToPath(new URL('../tmp/p00/axe-core-4.14.0/package/axe.min.js', import.meta.url));

async function checkAccessibility(page, name) {
  const script = `${url}/__p10_accessibility_test.js`;
  await page.route(script, route => route.fulfill({path: axePath, contentType: 'text/javascript'}));
  try { await page.addScriptTag({url: script}); }
  finally { await page.unroute(script); }
  const result = await page.evaluate(async () => {
    const {violations, incomplete, passes} = await window.axe.run('main');
    return {violations: violations.map(v => ({id: v.id, nodes: v.nodes.map(n => n.target)})), incomplete: incomplete.length, passes: passes.length};
  });
  assert.deepEqual(result.violations, [], `${name}: detectable accessibility violations`);
  console.log(JSON.stringify({accessibility: name, ...result}));
}
try {
  await mkdir(output, {recursive: true});
  browser = await chromium.launch({channel: 'chrome', headless: true});
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({viewport: {width, height: 900}, reducedMotion: 'reduce'});
    page.setDefaultTimeout(6500);
    let apiCalls = 0;
    const errors = [];
    page.on('request', request => {if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls++;});
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    const scannerHeading = page.getByRole('heading', {name: 'Check a transaction or contract', exact: true});
    if (enabled) {
      await page.getByRole('heading', {name: 'Sigil Monitor', exact: true}).waitFor();
      await page.getByText('No addresses in the saved watchlist or local Solana history.', {exact: true}).waitFor();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Skip to content');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'main-content');
      await page.evaluate(wallet => {
        const now = Date.now();
        const at = delta => new Date(now + delta).toISOString();
        const entry = (i, label, extra) => ({id: String(i), label, address: '0x' + String(i).padStart(40, '0'),
          network: 'mainnet', kind: 'wallet', status: 'unchecked', ...extra});
        localStorage.setItem('sigil.addressWatchlist.v1', JSON.stringify([
          entry(1, 'Offline provider', {status: 'unavailable', lastCheckedAt: at(-1000)}),
          entry(2, 'Unchecked' + 'W'.repeat(150)),
          entry(3, 'Flagged event', {status: 'high-risk', coverageStatus: 'limited', lastCheckedAt: at(-1000),
            approvalSummary: {healthScore: 1, totalActive: 2, high: 1, critical: 0, unlimited: 0}}),
          entry(4, 'Limited zero-event scope', {status: 'clean', coverageStatus: 'limited', lastCheckedAt: at(-1000),
            approvalSummary: {healthScore: 100, totalActive: 0, high: 0, critical: 0, unlimited: 0}}),
        ]));
        const report = {wallet, cluster: 'mainnet-beta', generatedAt: at(-121000), reportVersion: 'solana-manual-v1',
          commitment: 'finalized', status: 'no_delegates_found', accountsChecked: 0, delegates: [], limitations: ['Fixture only.'],
          slotRange: {min: 100, max: 101}, coverage: [
            {program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', status: 'complete', reason: 'fixture', slot: 100, accountCount: 0},
            {program: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', status: 'complete', reason: 'fixture', slot: 101, accountCount: 0},
          ]};
        const devnet = {...report, cluster: 'devnet', generatedAt: at(-1000), slotRange: {min: 300, max: 301},
          coverage: report.coverage.map(c => ({...c, slot: c.slot + 200}))};
        localStorage.setItem('sigil.solanaHistory.v1', JSON.stringify({version: 1, entries: [
          {report: devnet, digest: '1'.repeat(64)}, {report, digest: 'f'.repeat(64)},
        ]}));
      }, wallet);
      await page.reload();
      const review = page.getByRole('region', {name: 'Wallet review'});
      await review.getByText('6 local addresses · 4 suggested checks · 5 coverage gaps', {exact: true}).waitFor();
      assert.match(await review.getByRole('listitem').first().innerText(), /Flagged event/);
      for (const status of ['Unavailable', 'Not checked', 'Stale']) await review.getByText(status, {exact: true}).waitFor();
      await review.getByRole('button', {name: 'All addresses'}).press('Space');
      for (const status of ['Limited coverage', 'Checked scope']) await review.getByText(status, {exact: true}).waitFor();
      await review.getByRole('button', {name: 'Suggested checks'}).press('Space');
      if (accessibility) await checkAccessibility(page, `Monitor mixed evidence at ${width}px`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.screenshot({path: fileURLToPath(new URL(`monitor-${width}.png`, output)), fullPage: true});
      await review.getByRole('link', {name: 'View saved snapshots', exact: true}).click();
      await page.getByText('mainnet-beta · Legacy SPL slot 100', {exact: true}).waitFor();
      assert.equal(await page.getByText('devnet · Legacy SPL slot 300', {exact: true}).count(), 0);
      await page.getByRole('button', {name: 'Show all saved snapshots'}).press('Space');
      await page.getByText('devnet · Legacy SPL slot 300', {exact: true}).waitFor();
      await page.getByText('Snapshot evidence', {exact: true}).first().press('Enter');
      await page.getByText(/Digest v1 · 111111/).waitFor();
      if (accessibility) await checkAccessibility(page, `Scoped Solana history at ${width}px`);
      assert.equal(await page.getByLabel('Public wallet address').inputValue(), wallet);
      assert.equal(await page.getByLabel('Cluster', {exact: true}).inputValue(), 'mainnet-beta');
      await page.getByRole('link', {name: 'Sigil home'}).click();
      await page.getByRole('link', {name: 'EVM wallet hygiene', exact: true}).click();
      await page.getByRole('heading', {name: 'EVM wallet hygiene', exact: true}).waitFor();
      assert.equal(await page.getByText('Event-review heuristic', {exact: true}).count(), 0);
      const hygiene = page.getByRole('region', {name: 'Saved event evidence'});
      await hygiene.getByText('4 saved addresses · 3 suggested checks', {exact: true}).waitFor();
      if (accessibility) await checkAccessibility(page, `EVM hygiene at ${width}px`);
      await hygiene.getByRole('link', {name: 'Review approval events', exact: true}).click();
      assert.equal(new URL(page.url()).pathname, '/approvals');
      assert.equal(await page.getByPlaceholder('0x...').inputValue(), '0x' + '3'.padStart(40, '0'));
    } else {
      await scannerHeading.waitFor();
      await page.goto(url + '/monitor');
      await page.getByRole('heading', {name: 'Recorded approval events, sorted for review.'}).waitFor();
      await page.getByText('Event-review heuristic', {exact: true}).waitFor();
    }
    await page.getByRole('navigation', {name: 'Main navigation'}).getByRole('link', {name: 'Transaction check'}).click();
    await scannerHeading.waitFor();
    assert.equal(new URL(page.url()).pathname, '/scan');
    assert.equal(apiCalls, 0, 'Opening the command home and following links must not scan automatically');
    if (enabled) {
      await page.clock.install();
      let unavailable = false;
      await page.route('**/api/sigil/monitor/v2/solana/scan', async route => {
        const {wallet: requested, cluster} = route.request().postDataJSON();
        assert.equal(requested, wallet);
        assert.equal(cluster, 'mainnet-beta');
        const generatedAt = await page.evaluate(() => new Date(Date.now() - 110000).toISOString());
        await route.fulfill({json: {wallet, cluster, generatedAt, reportVersion: 'solana-manual-v1', commitment: 'finalized',
          status: 'no_delegates_found', accountsChecked: 0, delegates: [], limitations: ['Synthetic browser fixture'],
          slotRange: {min: 200, max: 201}, coverage: [
            {program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', status: 'complete', reason: 'fixture', slot: 200, accountCount: 0},
            {program: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', status: 'complete', reason: 'fixture', slot: 201, accountCount: 0},
          ], walletOwner: {status: 'observed', account: wallet, owner, slot: 202},
        }});
      });
      await page.route('**/solana-threat-registry-v1.json', async route => {
        if (unavailable) return route.fulfill({status: 503, body: ''});
        const now = await page.evaluate(() => Date.now());
        await route.fulfill({json: {version: 1, revisions: [{
          id: 'p10-synthetic', sequence: 1, cluster: 'mainnet-beta', policy: 'wallet-owner-v1', lifecycle: 'confirmed',
          severity: 'high', account: wallet, owner, incidentAt: now - 86400000, reviewedAt: now - 3000, validUntil: now + 120000,
          title: 'Synthetic P10 browser fixture', reviewer: 'Test fixture', guidance: 'Test only.',
          sources: ['https://example.com/fixture'],
        }]}});
      });
      await page.getByRole('link', {name: 'Sigil home'}).click();
      await page.getByRole('link', {name: 'Check wallet permissions', exact: true}).click();
      const submit = page.getByRole('button', {name: 'Check wallet', exact: true});
      await submit.click();
      await page.getByRole('button', {name: 'Check reviewed registry'}).click();
      await page.getByText('Matching wallet owner observed', {exact: true}).waitFor();
      await page.getByRole('link', {name: 'Sigil home'}).click();
      const checks = page.getByRole('region', {name: 'Recent incident checks'});
      await checks.getByText('1 reviewed rule · 1 match · 0 nonmatches · 0 unresolved', {exact: true}).waitFor();
      const disclosure = checks.getByText('Reviewed rule evidence', {exact: true});
      await disclosure.press('Enter');
      await checks.getByText('Synthetic P10 browser fixture', {exact: true}).waitFor();
      assert.match(await checks.innerText(), /Finalized slot 202/);
      if (accessibility) await checkAccessibility(page, `Incident evidence at ${width}px`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({path: fileURLToPath(new URL(`monitor-incident-${width}.png`, output)), fullPage: true});
      await page.clock.fastForward(12000);
      await checks.getByText('Stale evidence', {exact: true}).waitFor();
      const announcement = checks.getByRole('status');
      assert.match(await announcement.textContent(), /Mainnet wallet ending ngndJ: Stale evidence/);
      assert.equal(await disclosure.evaluate(node => node === document.activeElement && node.parentElement.open), true);
      if (accessibility) {
        const cdp = await page.context().newCDPSession(page);
        try {
          const {nodes} = await cdp.send('Accessibility.getFullAXTree');
          const byId = new Map(nodes.map(node => [node.nodeId, node]));
          function textIn(node) {
            if (!node) return '';
            if (node.role?.value === 'StaticText') return String(node.name?.value ?? '');
            return (node.childIds ?? []).map(id => textIn(byId.get(id))).join('');
          }
          const liveRegions = nodes.filter(node => !node.ignored && node.role?.value === 'status' &&
            node.properties?.some(property => property.name === 'live' && property.value?.value === 'polite'));
          assert.ok(liveRegions.some(node => /Mainnet wallet ending ngndJ: Stale evidence/.test(textIn(node))),
            `Expected scoped expiration text in a polite live region: ${JSON.stringify(liveRegions.map(textIn))}`);
        } finally { await cdp.detach(); }
      }
      assert.equal(await checks.getByText(/1 match/).count(), 0);
      assert.match(await checks.innerText(), /Historical: Match observed/);
      await checks.getByRole('link', {name: 'Recheck wallet'}).click();
      assert.equal(apiCalls, 1);
      assert.equal(await page.getByLabel('Public wallet address').inputValue(), wallet);
      await submit.click();
      unavailable = true;
      await page.getByRole('button', {name: 'Check reviewed registry'}).click();
      await page.getByText('Registry unavailable. Current exposure could not be checked.', {exact: true}).waitFor();
      await page.getByRole('link', {name: 'Sigil home'}).click();
      await checks.getByText('Registry unavailable', {exact: true}).waitFor();
      assert.match(await announcement.textContent(), /Mainnet wallet ending ngndJ: Registry unavailable/);
      assert.equal(await checks.getByText(/1 match|Historical: Match observed/).count(), 0);
      assert.equal(apiCalls, 2);
    }
    const callsBeforeReport = apiCalls;
    await page.route(requestUrl => requestUrl.pathname === '/api/sigil/history' &&
      requestUrl.searchParams.get('id') === analysisFixture.id, async route => {
      assert.equal(route.request().method(), 'GET');
      await route.fulfill({json: analysisFixture});
    });
    await page.goto(`${url}/analysis/${analysisFixture.id}?cached=1`);
    await page.getByText('Previously saved report', {exact: true}).waitFor();
    await page.getByText(analysisFixture.summary, {exact: true}).waitFor();
    await page.getByRole('main').getByRole('link', {name: 'Transaction check', exact: true}).click();
    await scannerHeading.waitFor();
    assert.equal(new URL(page.url()).pathname, '/scan');
    assert.equal(apiCalls, callsBeforeReport + 1, 'Saved-report navigation reads the report without a re-analysis');
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`P10 ${enabled ? 'flagged' : 'legacy'} routes passed at ${width}px.`);
  }
  if (accessibility) {
    const profile = await mkdtemp(fileURLToPath(new URL('chrome-qa-', output)));
    zoomProfile = await chromium.launchPersistentContext(profile, {channel: 'chrome', headless: true, viewport: {width: 1440, height: 900}});
    const settings = await zoomProfile.newPage();
    await settings.goto('chrome://settings/appearance');
    const select = settings.locator('settings-appearance-page #zoomLevel');
    await select.waitFor();
    const value = await select.locator('option').evaluateAll(options =>
      options.find(option => option.textContent.replace(/\s/g, '') === '200%')?.value);
    assert.ok(value, 'Chrome Page zoom has a 200% option');
    await select.selectOption(value);
    const page = await zoomProfile.newPage();
    await page.goto(url);
    await page.getByRole('heading', {name: 'Sigil Monitor', exact: true}).waitFor();
    const zoom = await page.evaluate(() => ({
      ratio: window.devicePixelRatio, width: window.innerWidth, contentWidth: document.documentElement.scrollWidth,
    }));
    assert.ok(zoom.ratio > 1.95 && zoom.ratio < 2.05, `Expected real page zoom, received ${JSON.stringify(zoom)}`);
    assert.ok(zoom.width >= 710 && zoom.width <= 730 && zoom.contentWidth <= zoom.width);
    assert.ok(await page.getByRole('navigation', {name: 'Main navigation'}).evaluate(nav => {
      return [...nav.querySelectorAll('a, summary')].every(node => {
        const bounds = node.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= window.innerWidth;
      });
    }), 'All primary navigation targets fit at 200%');
    const cdp = await zoomProfile.newCDPSession(page);
    const {nodes} = await cdp.send('Accessibility.getFullAXTree');
    for (const [role, name] of [['heading', 'Sigil Monitor'], ['region', 'Wallet review'],
      ['region', 'Recent incident checks'], ['link', 'Scan transaction'], ['link', 'Manage watchlist']]) {
      assert.ok(nodes.some(node => !node.ignored && node.role?.value === role && node.name?.value === name),
        `Expected ${role} ${name} in Chrome's accessibility tree`);
    }
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Skip to content');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'main-content');
    await page.evaluate(() => localStorage.setItem('sigil.addressWatchlist.v1', JSON.stringify([{
      id: 'p10-zoom-evidence', label: 'Long address label ' + 'W'.repeat(150), address: '0x' + 'a'.repeat(40),
      kind: 'wallet', network: 'mainnet', status: 'review', coverageStatus: 'limited', lastCheckedAt: new Date().toISOString(),
      approvalSummary: {healthScore: 50, totalActive: Number.MAX_SAFE_INTEGER, unlimited: 0, critical: 0, high: 0},
    }])));
    await page.reload();
    const row = page.getByRole('region', {name: 'Wallet review'}).getByRole('listitem');
    await row.getByText(/9007199254740991 approval-event candidates/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), zoom.width);
    await checkAccessibility(page, 'Populated Monitor at Chrome 200% zoom');
    const {data} = await cdp.send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
    await writeFile(new URL('monitor-zoom-200.png', output), Buffer.from(data, 'base64'));
    console.log(JSON.stringify({browserZoom: '200%', accessibilityTree: 'named regions, headings and links', ...zoom}));
  }
  if (enabled && process.argv.includes('--live-incident')) {
    const incident = '9w2e3kpt5XUQXLdGb51nRWZoh4JFs6FL7TdEYsvKq6Wb';
    const expectedOwner = 'GKJBELftW5Rjg24wP88NRaKGsEBtrPLgMiv3DhbJwbzQ';
    const page = await browser.newPage({viewport: {width: 390, height: 844}});
    page.setDefaultTimeout(24000);
    await page.goto(`${url}/solana?wallet=${incident}&cluster=mainnet-beta`);
    const pending = page.waitForResponse(r => new URL(r.url()).pathname === '/api/sigil/monitor/v2/solana/scan');
    await page.getByRole('button', {name: 'Check wallet', exact: true}).click();
    const response = await pending;
    assert.equal(response.status(), 200);
    const {walletOwner} = await response.json();
    assert.equal(walletOwner?.account, incident);
    assert.equal(walletOwner?.owner, expectedOwner);
    assert.equal(walletOwner?.status, 'observed');
    await page.getByRole('button', {name: 'Check reviewed registry'}).click();
    await page.getByText('Matching wallet owner observed', {exact: true}).waitFor();
    await page.getByRole('link', {name: 'Sigil home'}).click();
    const checks = page.getByRole('region', {name: 'Recent incident checks'});
    await checks.getByText('1 reviewed rule · 1 match · 0 nonmatches · 0 unresolved', {exact: true}).waitFor();
    await checks.getByText('Reviewed rule evidence', {exact: true}).click();
    await checks.getByText(/November 2025 Solana wallet-owner reassignment/).waitFor();
    assert.match(await checks.innerText(), new RegExp(`Finalized slot ${walletOwner.slot}`));
    await page.close();
    console.log(`P10 live Mainnet incident handoff passed at finalized slot ${walletOwner.slot}.`);
  }
} finally {
  await zoomProfile?.close();
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
