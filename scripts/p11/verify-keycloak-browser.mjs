import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, readdir, unlink, rmdir, writeFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {getCACertificates, setDefaultCACertificates} from 'node:tls';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {fixturePool, load} from './verify-watch-store.mjs';
import {operatorClient, operatorFixture, operatorRealm, verifyOperatorBrowser} from './operator-fixture.mjs';

const root = new URL('../../artifacts/sigil/', import.meta.url);
const clientId = 'sigil-p11-browser';
const secret = () => randomBytes(32).toString('hex');
const run = (file, args, stage) => {
  const result = spawnSync(file, args, {encoding: 'utf8', windowsHide: true, timeout: 30000});
  if (result.error || result.status !== 0) throw new Error(`${stage} failed (${result.error?.code ?? result.status})`);
  return result.stdout.trim();
};
const docker = (args, stage) => run('docker', args, stage);

export async function verifyKeycloakBrowser(dbPort, passwords) {
  const image = docker(['image', 'inspect',
    'quay.io/keycloak/keycloak@sha256:82a77884f3af238beab1e7afd63b5f530e1b5c0590bd7aa60b40a40463e29b2c',
    '--format', '{{.Id}}'], 'inspect cached Keycloak');
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  const base = await mkdtemp(join(tmpdir(), 'sigil-p11-https-'));
  const container = `sigil-p11-idp-${randomUUID()}`;
  const certPassword = secret();
  const caBefore = getCACertificates('default');
  const pools = [];
  let started = false;
  let browser;
  let server;
  let app;
  try {
    const p12 = join(base, 'loopback.p12');
    const cert = join(base, 'loopback.pem');
    run('keytool', ['-genkeypair', '-alias', 'sigil-p11', '-keyalg', 'RSA', '-keysize', '2048', '-storetype', 'PKCS12',
      '-keystore', p12, '-storepass', certPassword, '-dname', 'CN=localhost', '-ext', 'SAN=dns:localhost,ip:127.0.0.1',
      '-validity', '1', '-noprompt'], 'generate ephemeral loopback certificate');
    run('keytool', ['-exportcert', '-rfc', '-alias', 'sigil-p11', '-keystore', p12, '-storepass', certPassword, '-file', cert],
      'export ephemeral certificate');
    setDefaultCACertificates([...caBefore, await readFile(cert, 'utf8')]);
    server = createServer({pfx: await readFile(p12), passphrase: certPassword}, (req, res) => {
      if (app) app(req, res);
      else res.writeHead(503).end();
    });
    await new Promise((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
    const origin = `https://127.0.0.1:${server.address().port}`;
    const clientSecret = secret();
    const people = ['tenant-one', 'tenant-two'].map(username => ({username, password: secret()}));
    const operator = operatorFixture(origin);
    await writeFile(join(base, operatorRealm + '-realm.json'), JSON.stringify(operator.realm));
    await writeFile(join(base, 'sigil-p11-realm.json'), JSON.stringify({
      realm: 'sigil-p11', enabled: true, registrationAllowed: false, resetPasswordAllowed: false, sslRequired: 'all',
      clients: [{clientId, secret: clientSecret, protocol: 'openid-connect', publicClient: false,
        standardFlowEnabled: true, implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
        redirectUris: [origin + '/cloud/auth/callback'], attributes: {'pkce.code.challenge.method': 'S256'}}],
      users: people.map(({username, password}) => ({username, enabled: true, emailVerified: true,
        email: username + '@example.invalid', firstName: 'Synthetic', lastName: 'Tenant',
        credentials: [{type: 'password', value: password, temporary: false}]})),
    }));
    docker(['run', '--detach', '--rm', '--pull', 'never', '--name', container, '-p', '127.0.0.1::8443',
      '--mount', `type=bind,source=${base},target=/opt/keycloak/data/import,readonly`, image,
      'start-dev', '--import-realm', '--hostname=localhost', '--http-enabled=false',
      '--https-key-store-file=/opt/keycloak/data/import/loopback.p12', `--https-key-store-password=${certPassword}`], 'start Keycloak fixture');
    started = true;
    const bound = /^127\.0\.0\.1:(\d+)$/.exec(docker(['port', container, '8443/tcp'], 'inspect Keycloak publication'));
    assert.ok(bound, 'Keycloak must be bound only to IPv4 loopback');
    const issuer = `https://localhost:${bound[1]}/realms/sigil-p11`;
    const operatorIssuer = new URL('/realms/' + operatorRealm, issuer).href;
    const discovery = issuer + '/.well-known/openid-configuration';
    let ready = false;
    for (let attempt = 0; attempt < 45; attempt++) {
      try {
        const response = await fetch(discovery, {redirect: 'error', signal: AbortSignal.timeout(3000)});
        if (response.ok) {assert.equal((await response.json()).issuer, issuer); ready = true; break;}
      } catch (cause) {
        if (cause instanceof assert.AssertionError) throw cause;
      }
      await delay(1000);
    }
    assert.ok(ready, 'Keycloak HTTPS issuer discovery did not become ready');
    const web = join(base, 'web');
    const appRequire = createRequire(new URL('package.json', root));
    const {build} = await import(pathToFileURL(appRequire.resolve('vite')).href);
    await build({configFile: fileURLToPath(new URL('vite.config.ts', root)), envDir: false,
      define: {'import.meta.env.VITE_SIGIL_STAGING_CLOUD': '"true"'},
      build: {outDir: web, emptyOutDir: false}});
    const pool = role => {
      const current = fixturePool(dbPort, passwords[role], role);
      pools.push(current);
      return current;
    };
    const watches = pool('sigil_cloud_app');
    const session = pool('sigil_cloud_session');
    const identity = pool('sigil_cloud_identity');
    const erasure = pool('sigil_cloud_erase');
    app = await load('staging-app').createP11StagingApp({origin, issuer, clientId, clientSecret, webRoot: web,
      operator: {issuer: operatorIssuer, clientId: operatorClient, clientSecret: operator.clientSecret},
      connectWatch: () => watches.connect(), connectErase: () => erasure.connect(),
      querySession: (sql, params) => session.query(sql, params), queryIdentity: (sql, params) => identity.query(sql, params)});

    const {chromium} = createRequire(import.meta.url)('playwright');
    browser = await chromium.launch({channel: 'chrome', headless: true});
    const contexts = [];
    for (const [index, person] of people.entries()) {
      const context = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: index ? 390 : 1440, height: 900}});
      contexts.push(context);
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.origin === origin || url.origin === new URL(issuer).origin ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.goto(origin + '/settings/cloud');
      const auth = page.waitForResponse(response => response.url() === origin + '/cloud/auth/login');
      await page.getByRole('button', {name: 'Sign in to cloud'}).click();
      const redirect = await auth;
      assert.equal(await redirect.request().headerValue('origin'), origin, 'native login form preserves exact Origin');
      assert.equal(redirect.status(), 303, 'Sigil login must redirect to Keycloak');
      assert.equal(new URL(redirect.headers().location).origin, new URL(issuer).origin);
      await page.locator('#username').waitFor();
      assert.equal(new URL(page.url()).origin, new URL(issuer).origin);
      assert.equal((await context.cookies(issuer)).some(cookie => cookie.name.startsWith('__Host-sigil-')), false);
      await page.locator('#username').fill(person.username);
      await page.locator('#password').fill(person.password);
      await page.locator('#kc-login').click();
      await page.getByRole('heading', {name: 'Cloud watches'}).waitFor();
      const cookie = (await context.cookies(origin)).find(value => value.name === '__Host-sigil-cloud');
      assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Lax' && cookie.domain === '127.0.0.1');
      await page.getByLabel('Label', {exact: true}).fill(`Private label ${index + 1}`);
      await page.getByLabel('Public address', {exact: true}).fill('0x' + '1'.padStart(40, '0'));
      await page.getByRole('checkbox', {name: /Store these public addresses/}).check();
      await page.getByRole('button', {name: 'Add cloud watch'}).click();
      await page.getByRole('button', {name: `Remove Private label ${index + 1} from cloud`}).waitFor();
      assert.equal(await page.getByText(`Private label ${index === 0 ? 2 : 1}`, {exact: true}).count(), 0);
    }
    const [first, second] = contexts.map(context => context.pages()[0]);
    const order = page => page.getByRole('combobox', {name: 'Cloud watch order'});
    await order(first).selectOption('label');
    await first.getByText('Cloud watch order saved.', {exact: true}).waitFor();
    await first.reload();
    assert.equal(await order(first).inputValue(), 'label');
    assert.equal(await order(second).inputValue(), 'recent');
    assert.equal((await contexts[0].request.get(origin + '/staging-operator/callback')).status(), 403,
      'real tenant session alone cannot authorize operator status');
    const exported = await first.evaluate(async () => {
      const session = await (await fetch('/cloud/api/session')).json();
      const response = await fetch('/cloud/api/export', {method: 'POST', headers: {'X-Sigil-Csrf': session.csrfToken}});
      return {status: response.status, data: await response.json()};
    });
    assert.equal(exported.status, 200);
    assert.deepEqual(exported.data.watches.map(watch => watch.label), ['Private label 1']);
    assert.deepEqual(exported.data.preferences, {watchOrder: 'label'});
    await first.getByRole('checkbox', {name: /Confirm permanent deletion/}).check();
    await first.getByRole('button', {name: 'Delete cloud account'}).click();
    await first.getByRole('button', {name: 'Sign in to cloud'}).waitFor();
    assert.equal((await contexts[0].cookies(origin)).some(cookie => cookie.name === '__Host-sigil-cloud'), false);
    await second.reload();
    await second.getByRole('button', {name: 'Remove Private label 2 from cloud'}).waitFor();
    await second.getByRole('button', {name: 'Sign out'}).click();
    await second.getByRole('button', {name: 'Sign in to cloud'}).waitFor();
    console.log(`P11 real Keycloak HTTPS browser: two signed-in tenants, distinct hosts and private labels, export, erasure and logout passed (${image}).`);
    await verifyOperatorBrowser(browser, origin, operatorIssuer, operator.people);
  } finally {
    try {
      await browser?.close();
      if (server?.listening) await new Promise(resolve => server.close(resolve));
      await Promise.all(pools.map(pool => pool.end()));
    } finally {
      try {if (started) docker(['stop', '--time', '5', container], 'remove owned Keycloak fixture');}
      finally {
        setDefaultCACertificates(caBefore);
        async function empty(path) {
          for (const entry of await readdir(path, {withFileTypes: true})) {
            const item = join(path, entry.name);
            if (entry.isDirectory()) await empty(item);
            else await unlink(item);
          }
          await rmdir(path);
        }
        await empty(base);
      }
    }
  }
}
