import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const storeTestAccounts = [
  'cccccccc-0000-4000-8000-000000000003',
  'dddddddd-0000-4000-8000-000000000004',
];

export function load(...files) {
  const apiRequire = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url));
  const { buildSync } = apiRequire('esbuild');
  const { outputFiles: [script] } = buildSync({
    stdin: {contents: files.map(file => `export * from './${file}.ts';`).join('\n'),
      resolveDir: fileURLToPath(new URL('../../artifacts/api-server/src/monitoring/cloud/', import.meta.url))},
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false,
  });
  const module = {exports: {}};
  vm.compileFunction(script.text, ['module', 'exports', 'require'])(module, module.exports, apiRequire);
  return module.exports;
}

export function fixturePool(port, password, user, database = 'sigil_p11_staging') {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  assert.match(password, /^[a-f0-9]{64}$/);
  const { Pool } = createRequire(new URL('../../lib/db/package.json', import.meta.url))('pg');
  return new Pool({host: '127.0.0.1', port, database, user,
    password, ssl: false, max: 2, connectionTimeoutMillis: 4000, query_timeout: 9000});
}

export async function verifyWatchStore(port, password) {
  const pool = fixturePool(port, password, 'sigil_cloud_app');
  const store = load('watch-store').createCloudWatchStore(() => pool.connect());
  const [first, second] = storeTestAccounts;
  const address = '0x0000000000000000000000000000000000000001';
  const input = (label, watches = [{chain: 'eip155:1', address, label}]) => ({
    consent: {affirmed: true, version: store.consentVersion}, watches,
  });
  try {
    const {rows: [identity]} = await pool.query(`SELECT current_user AS role, current_database() AS database,
      rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
    assert.deepEqual(identity, {role: 'sigil_cloud_app', database: 'sigil_p11_staging', rolsuper: false, rolbypassrls: false});
    await assert.rejects(() => pool.query('SELECT digest FROM sigil_cloud.sessions'), {code: '42501'});
    assert.equal((await store.list(first)).length, 0);
    await assert.rejects(() => store.importSelected(first, {watches: input('Unconfirmed').watches}), {code: 'bad_selection'});
    const [owned] = await store.importSelected(first, input('First private label'));
    const [other] = await store.importSelected(second, input('Second private label'));
    assert.notEqual(owned.id, other.id);
    assert.equal(owned.consentVersion, 'cloud-watch-v1');
    assert.equal((await store.importSelected(first, input('Do not replace consent')))[0].consentedAt, owned.consentedAt);
    assert.equal((await store.list(first))[0].label, 'First private label');
    assert.equal(await store.rename(first, other.id, 'Foreign edit'), null);
    assert.equal(await store.remove(first, other.id), false);
    assert.equal((await store.rename(first, owned.id, 'My new label')).label, 'My new label');
    const archive = await store.exportAccount(second);
    assert.deepEqual(Object.keys(archive.account).sort(), ['createdAt', 'id']);
    assert.deepEqual(Array.from(archive.watches, row => row.label), ['Second private label']);
    assert.equal(await store.remove(first, owned.id), true);
    assert.equal(await store.remove(first, owned.id), false);
    assert.equal((await store.list(first)).length, 0);
    const [consentedAgain] = await store.importSelected(first, input('New affirmative consent'));
    assert.notEqual(consentedAgain.id, owned.id, 'Opt-in after removal gets a distinct watch identity');
    const concurrentAddress = '0x0000000000000000000000000000000000000002';
    const race = await Promise.all(['Concurrent first', 'Concurrent second'].map(label =>
      store.importSelected(first, input(label, [{chain: 'eip155:1', address: concurrentAddress, label}]))));
    const resultIds = race.map(result => result.find(row => row.address === concurrentAddress)?.id);
    assert.ok(resultIds[0] && resultIds[0] === resultIds[1]);
    assert.equal((await store.list(first)).filter(row => row.address === concurrentAddress).length, 1);
    await assert.rejects(() => store.list('eeeeeeee-0000-4000-8000-000000000005'), {code: 'account_unavailable'});
    const clients = await Promise.all([pool.connect(), pool.connect()]);
    try {
      for (const client of clients) assert.equal((await client.query('SELECT id FROM sigil_cloud.watches')).rows.length, 0,
        'Neither pooled client may retain tenant visibility');
    } finally { for (const client of clients) client.release(); }
    console.log('P11 actual PostgreSQL watch store: affirmative import, replay/concurrent idempotence, tenant separation, export, removal and pooled reset passed.');
  } finally { await pool.end(); }
}

export async function verifySessionStore(port, password) {
  const pool = fixturePool(port, password, 'sigil_cloud_session');
  const repository = load('session-store').createCloudSessionStore((sql, params) => pool.query(sql, params));
  let now = Date.now();
  const sessions = load('session').createCloudSessions(repository, () => now);
  try {
    await assert.rejects(() => pool.query('SELECT label FROM sigil_cloud.watches'), {code: '42501'});
    await assert.rejects(() => pool.query('SELECT oidc_subject FROM sigil_cloud.accounts'), {code: '42501'});
    const issued = await sessions.issue(storeTestAccounts[1], now);
    const {rows} = await pool.query('SELECT digest FROM sigil_cloud.sessions');
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].digest, issued.token);
    const session = await sessions.resolve(issued.token);
    assert.equal(session.accountId, storeTestAccounts[1]);
    assert.equal(session.authenticatedAt, now);
    assert.equal(session.expiresAt, issued.expiresAt);
    now = issued.expiresAt;
    assert.equal(await sessions.resolve(issued.token), null);
    await sessions.revoke(session);
    assert.equal((await pool.query('SELECT digest FROM sigil_cloud.sessions')).rows.length, 0);
    console.log('P11 PostgreSQL session store: role separation, digest-only storage, expiry and revocation passed.');
  } finally { await pool.end(); }
}

export async function verifyOidcStore(port, password) {
  const pool = fixturePool(port, password, 'sigil_cloud_identity');
  const repository = load('oidc-store').createOidcStore((sql, params) => pool.query(sql, params));
  try {
    await assert.rejects(() => pool.query('SELECT digest FROM sigil_cloud.sessions'), {code: '42501'});
    await assert.rejects(() => pool.query('SELECT label FROM sigil_cloud.watches'), {code: '42501'});
    const identity = {issuer: 'https://issuer.example.test', subject: 'identity-first', authenticatedAt: Date.now()};
    const ids = await Promise.all([repository.accountFor(identity), repository.accountFor(identity)]);
    assert.equal(ids[0], ids[1]);
    assert.notEqual(ids[0], await repository.accountFor({...identity, issuer: 'https://another.example.test'}));
    const now = Date.now();
    const attempt = {state: 's'.repeat(43), nonce: 'n'.repeat(43), verifier: 'v'.repeat(43), expiresAt: now + 300000};
    const digest = 'd'.repeat(43);
    await repository.save(digest, attempt);
    assert.equal(await repository.consume(digest, 'x'.repeat(43), now), null);
    const claims = await Promise.all([repository.consume(digest, attempt.state, now), repository.consume(digest, attempt.state, now)]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(claims.find(Boolean).expiresAt, attempt.expiresAt);
    await repository.save(digest, attempt);
    assert.equal(await repository.consume(digest, attempt.state, attempt.expiresAt), null);
    console.log('P11 PostgreSQL OIDC store: separate role, issuer+subject identity, atomic one-time callback claim and expiry passed.');
  } finally { await pool.end(); }
}

export async function verifyWatchHttp(port, watchPassword, sessionPassword, erasePassword, runSql) {
  const webPool = fixturePool(port, watchPassword, 'sigil_cloud_app');
  const sessionPool = fixturePool(port, sessionPassword, 'sigil_cloud_session');
  const erasePool = fixturePool(port, erasePassword, 'sigil_cloud_erase');
  const {createCloudWatchStore, createCloudSessionStore, createCloudSessions, CLOUD_SESSION_COOKIE, createCloudWatchRouter,
    createCloudAccountEraser, CLOUD_ERASE_CONFIRMATION} =
    load('watch-store', 'session-store', 'session', 'watch-router', 'account-erasure');
  const watchStore = createCloudWatchStore(() => webPool.connect());
  const repository = createCloudSessionStore((sql, params) => sessionPool.query(sql, params));
  const sessions = createCloudSessions(repository);
  const eraseAccount = createCloudAccountEraser(() => erasePool.connect());
  const express = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url))('express');
  const origin = 'https://sigil-p11.test';
  const app = express();
  app.use(createCloudWatchRouter({origin, sessions, store: watchStore, eraseAccount}));
  let server;
  try {
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.once('error', reject);
    });
    const endpoint = `http://127.0.0.1:${server.address().port}`;
    const [first, second] = storeTestAccounts;
    async function asAccount(accountId) {
      const {token} = await sessions.issue(accountId, Date.now());
      const cookie = `${CLOUD_SESSION_COOKIE}=${token}`;
      const context = await fetch(endpoint + '/session', {headers: {cookie}, signal: AbortSignal.timeout(7000)});
      assert.equal(context.status, 200);
      const {csrfToken} = await context.json();
      return (path, method = 'GET', body) => fetch(endpoint + path, {
        method, signal: AbortSignal.timeout(7000),
        headers: {cookie, origin, 'X-Sigil-Csrf': csrfToken, 'Content-Type': 'application/json'},
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    }
    const a = await asAccount(first);
    const b = await asAccount(second);
    assert.deepEqual(await (await a('/preferences')).json(), {preferences: {watchOrder: 'recent'}});
    assert.equal((await a('/preferences', 'PATCH', {watchOrder: 'label', accountId: second})).status, 400);
    assert.equal((await a('/preferences', 'PATCH', {watchOrder: 'label', notificationsEnabled: true})).status, 400);
    assert.equal((await a('/preferences', 'PATCH', {watchOrder: 'unknown'})).status, 400);
    assert.deepEqual(await (await a('/preferences', 'PATCH', {watchOrder: 'label'})).json(), {preferences: {watchOrder: 'label'}});
    assert.deepEqual(await (await b('/preferences')).json(), {preferences: {watchOrder: 'recent'}});
    const scoped = await a('/watches');
    assert.equal(scoped.status, 200);
    assert.match(scoped.headers.get('cache-control'), /no-store/);
    const [{label}] = (await scoped.json()).watches.filter(row => row.address.endsWith('0001'));
    assert.equal(label, 'New affirmative consent');
    const exportResponse = await b('/export', 'POST');
    assert.equal(exportResponse.status, 200);
    assert.match(exportResponse.headers.get('cache-control'), /no-store/);
    assert.match(exportResponse.headers.get('content-disposition'), /^attachment;/);
    const archive = await exportResponse.json();
    assert.deepEqual(Object.keys(archive).sort(), ['account', 'preferences', 'version', 'watches']);
    assert.equal(archive.version, 'cloud-watch-export-v2');
    assert.deepEqual(archive.preferences, {watchOrder: 'recent'});
    assert.deepEqual((await (await a('/export', 'POST')).json()).preferences, {watchOrder: 'label'});
    assert.deepEqual(Object.keys(archive.account).sort(), ['createdAt', 'id']);
    assert.equal(archive.account.id, second);
    assert.equal(new Date(archive.account.createdAt).toISOString(), archive.account.createdAt);
    assert.deepEqual(archive.watches.map(row => row.label), ['Second private label']);
    assert.deepEqual(Object.keys(archive.watches[0]).sort(), ['address', 'chain', 'consentVersion', 'consentedAt', 'id', 'label']);
    assert.equal(archive.watches[0].consentVersion, 'cloud-watch-v1');
    assert.equal(new Date(archive.watches[0].consentedAt).toISOString(), archive.watches[0].consentedAt);
    const watchId = archive.watches[0].id;
    assert.equal((await a(`/watches/${watchId}`, 'PATCH', {label: 'Foreign edit'})).status, 404);
    assert.equal((await a('/watches/invalid', 'PATCH', {label: 'Invalid ID'})).status, 400);
    assert.equal((await a(`/watches/${watchId}`, 'DELETE')).status, 204);
    assert.equal((await (await b('/watches')).json()).watches[0].label, 'Second private label');
    assert.equal(runSql(`SELECT count(*) FROM sigil_cloud.watch_removals WHERE watch_id = '${watchId}'`,
      'verify foreign remove emits no marker'), '0');
    const disposableInput = {consent: {affirmed: true, version: 'cloud-watch-v1'},
      watches: [{chain: 'eip155:1', address: '0x' + 'd'.repeat(40), label: 'Restoration control'}]};
    const disposable = (await (await b('/watches/import', 'POST', disposableInput)).json()).watches
      .find(watch => watch.label === 'Restoration control');
    const removedSnapshot = JSON.parse(runSql(`SELECT row_to_json(w) FROM sigil_cloud.watches w WHERE id = '${disposable.id}'`,
      'capture synthetic watch before opt-out'));
    runSql(`ALTER TABLE sigil_cloud.watch_removals ADD CONSTRAINT synthetic_remove_failure CHECK (watch_id <> '${disposable.id}')`,
      'force watch removal receipt failure');
    assert.equal((await b(`/watches/${disposable.id}`, 'DELETE')).status, 503);
    assert.ok((await (await b('/watches')).json()).watches.some(watch => watch.id === disposable.id));
    runSql('ALTER TABLE sigil_cloud.watch_removals DROP CONSTRAINT synthetic_remove_failure', 'allow watch removal receipt');
    assert.equal((await b(`/watches/${disposable.id}`, 'DELETE')).status, 204);
    assert.equal((await b(`/watches/${disposable.id}`, 'DELETE')).status, 204);
    const watchMarker = JSON.parse(runSql(`SELECT row_to_json(w) FROM sigil_cloud.watch_removals w WHERE watch_id = '${disposable.id}'`,
      'retain synthetic opt-out marker outside restored state'));
    assert.deepEqual(Object.keys(watchMarker).sort(), ['account_id', 'removed_at', 'watch_id']);
    const newWatch = (await (await b('/watches/import', 'POST', disposableInput)).json()).watches
      .find(watch => watch.label === 'Restoration control');
    assert.notEqual(newWatch.id, disposable.id, 'a later opt-in must be a distinct watch');
    assert.equal((await b('/logout', 'POST')).status, 204);
    assert.equal((await b('/watches')).status, 401);
    assert.equal((await a('/watches')).status, 200);
    console.log('P11 HTTP with actual PostgreSQL: two session cookies, tenant-bound export, foreign edit/removal and isolated logout passed.');

    const newB = await asAccount(second);
    const secondSessionA = await asAccount(first);
    const snapshot = JSON.parse(runSql(`SELECT jsonb_build_object(
      'accounts', (SELECT jsonb_agg(acc) FROM sigil_cloud.accounts acc WHERE id = '${first}'),
      'watches', (SELECT jsonb_agg(w) FROM sigil_cloud.watches w WHERE account_id = '${first}'),
      'sessions', (SELECT jsonb_agg(s) FROM sigil_cloud.sessions s WHERE account_id = '${first}')
    )`, 'capture isolated synthetic pre-erasure fixture'));
    assert.equal(snapshot.accounts.length, 1);
    assert.equal(snapshot.accounts[0].watch_order, 'label');
    assert.equal(snapshot.sessions.length, 2);
    assert.ok(snapshot.watches.length > 0);
    await assert.rejects(() => erasePool.query('SELECT oidc_subject FROM sigil_cloud.accounts'), {code: '42501'});
    await assert.rejects(() => erasePool.query('SELECT label FROM sigil_cloud.watches'), {code: '42501'});
    runSql(`ALTER TABLE sigil_cloud.account_erasures ADD CONSTRAINT synthetic_ledger_failure CHECK (account_id <> '${first}');`,
      'install synthetic ledger-write failure');
    const failedErase = await a('/account/erase', 'POST', {confirmation: CLOUD_ERASE_CONFIRMATION});
    assert.equal(failedErase.status, 503);
    assert.equal(failedErase.headers.get('set-cookie'), null);
    assert.equal((await secondSessionA('/watches')).status, 200);
    assert.equal((await watchStore.list(first)).length, snapshot.watches.length);
    runSql('ALTER TABLE sigil_cloud.account_erasures DROP CONSTRAINT synthetic_ledger_failure;',
      'remove synthetic ledger-write failure');
    const pendingWrite = watchStore.importSelected(first, {
      consent: {affirmed: true, version: watchStore.consentVersion},
      watches: [{chain: 'eip155:1', address: '0x' + 'e'.repeat(40), label: 'Concurrent synthetic watch'}],
    });
    const [erased, concurrent] = await Promise.allSettled([
      a('/account/erase', 'POST', {confirmation: CLOUD_ERASE_CONFIRMATION}), pendingWrite,
    ]);
    if (erased.status !== 'fulfilled') throw erased.reason;
    assert.equal(erased.value.status, 204);
    if (concurrent.status === 'rejected') assert.equal(concurrent.reason.code, 'account_unavailable');
    assert.equal((await a('/watches')).status, 401);
    assert.equal((await secondSessionA('/watches')).status, 401);
    assert.equal((await newB('/watches')).status, 200);
    assert.equal((await a('/preferences')).status, 401);
    assert.deepEqual(await (await newB('/preferences')).json(), {preferences: {watchOrder: 'recent'}});
    await assert.rejects(() => watchStore.list(first), {code: 'account_unavailable'});
    await eraseAccount(first);

    const recoveryManifest = JSON.parse(runSql(`SELECT jsonb_build_object('id', account_id, 'erasedAt', erased_at)
      FROM sigil_cloud.account_erasures WHERE account_id = '${first}'`, 'retain synthetic erasure manifest outside restored state'));
    assert.equal(recoveryManifest.id, first);
    assert.deepEqual(Object.keys(recoveryManifest).sort(), ['erasedAt', 'id']);
    const tableRows = ['accounts', 'watches', 'sessions'].map(table => {
      const data = JSON.stringify(snapshot[table]);
      assert.ok(!data.includes('$p11_fixture$'));
      return `INSERT INTO sigil_cloud.${table} SELECT * FROM jsonb_populate_recordset(NULL::sigil_cloud.${table}, $p11_fixture$${data}$p11_fixture$::jsonb);`;
    }).join('\n');
    // Only the test restores synthetic rows. The HTTP listener is closed during replay.
    await new Promise(resolve => server.close(resolve));
    server = null;
    runSql(`DELETE FROM sigil_cloud.account_erasures WHERE account_id = '${first}';\n${tableRows}`,
      'simulate restoration of only the erased synthetic account rows');
    assert.ok((await watchStore.list(first)).length > 0);
    await eraseAccount(recoveryManifest.id);
    const counts = JSON.parse(runSql(`SELECT jsonb_build_array(
      (SELECT count(*) FROM sigil_cloud.accounts WHERE id = '${first}'),
      (SELECT count(*) FROM sigil_cloud.watches WHERE account_id = '${first}'),
      (SELECT count(*) FROM sigil_cloud.sessions WHERE account_id = '${first}'),
      (SELECT count(*) FROM sigil_cloud.account_erasures WHERE account_id = '${first}')
    )`, 'verify synthetic re-erasure and ledger'));
    assert.deepEqual(counts, [0, 0, 0, 1]);
    const restoreData = JSON.stringify(removedSnapshot);
    assert.ok(!restoreData.includes('$p11_fixture$'));
    // A single backup cannot contain both an old watch and its later re-opt-in.
    // Isolate replay from HTTP and remove the later row before reproducing that older snapshot.
    runSql(`BEGIN;
      DELETE FROM sigil_cloud.watches WHERE id = '${newWatch.id}';
      DELETE FROM sigil_cloud.watch_removals WHERE watch_id = '${watchMarker.watch_id}';
      INSERT INTO sigil_cloud.watches SELECT * FROM jsonb_populate_record(NULL::sigil_cloud.watches, $p11_fixture$${restoreData}$p11_fixture$::jsonb);
      COMMIT;`, 'simulate watch restored from before opt-out');
    assert.ok((await watchStore.list(second)).some(watch => watch.id === disposable.id));
    await watchStore.remove(watchMarker.account_id, watchMarker.watch_id);
    assert.equal((await watchStore.list(second)).length, 1);
    console.log('P11 account erasure: confirmed HTTP deletion, concurrent write, all owned sessions revoked, other tenant intact, and synthetic restore/re-erasure passed.');
    console.log('P11 watch opt-out: marker rollback, no foreign marker, repeated removal, new consent ID and synthetic restore/re-removal passed.');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await Promise.all([webPool.end(), sessionPool.end(), erasePool.end()]);
  }
}
