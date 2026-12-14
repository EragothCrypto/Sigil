const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {buildSync} = require('esbuild');
const express = require('express');

function load(file) {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/${file}.ts`], bundle: true,
    platform: 'node', format: 'cjs', packages: 'external', write: false});
  const module = {exports: {}};
  vm.runInNewContext(bundle.text, {module, exports: module.exports, require, Buffer, URL, AbortController});
  return module.exports;
}

test('private watch HTTP requires a session, exact mutation origin and CSRF; never uses a client account ID', async () => {
  const {createCloudWatchRouter} = load('watch-router');
  const {createCloudSessions, CLOUD_SESSION_COOKIE} = load('session');
  const a = 'aaaaaaaa-0000-4000-8000-000000000001';
  const b = 'bbbbbbbb-0000-4000-8000-000000000002';
  const origin = 'https://127.0.0.1:5187';
  const records = new Map();
  const calls = [];
  const dfxCalls = [];
  const erased = [];
  let now = 1800000000000;
  const session = createCloudSessions({
    save: async (key, value) => records.set(key, value),
    find: async key => records.get(key) ?? null,
    revoke: async key => records.delete(key),
  }, () => now);
  const aCookie = `${CLOUD_SESSION_COOKIE}=${(await session.issue(a, now)).token}`;
  const bCookie = `${CLOUD_SESSION_COOKIE}=${(await session.issue(b, now)).token}`;
  const app = express();
  app.use(createCloudWatchRouter({origin, sessions: session, eraseAccount: async accountId => {erased.push(accountId);},
    monitoringHistory: async (accountId, id) => accountId === a && id === a ? {watchId: id, history: []} : null,
    monitoringExport: async (accountId, id, params) => accountId === a && id === a ? {watchId: id, section: params[0]} : null,
    dfx: {
      exportArchive: async (tenant,id) => tenant === a && id === a ?
        {watchId: id, optedInAt: '2026-11-30T00:00:00Z', includeHistory: false, latestFresh: true, items: [{state:'no_match'},{state:'current_position'}]} : null,
      setConsent: async (tenant,id,enabled,includeHistory) => {dfxCalls.push([tenant,id,enabled,includeHistory]); return tenant === a && id === a;},
      capture: async (tenant,id) => {dfxCalls.push([tenant,id]); return tenant === a && id === a ? {stored:true} : null;},
    },
    inbox: {
      read: async (tenant, id) => tenant === a && id === a ? {optedIn: true, items: [], truncated: false} : null,
      setOptIn: async (tenant, id, value) => tenant === a && id === a && value === false,
      ack: async (tenant, id, key) => tenant === a && id === a && key.version === '1',
      exportPage: async (tenant, id, cursor) => tenant === a && id === a ? {watchId: id, cursor} : null,
    },
    store: {
    consentVersion: 'cloud-watch-v1',
    list: async accountId => {calls.push(['list', accountId]); return [];},
    importSelected: async (accountId, body) => {calls.push(['import', accountId, body]); return [];},
    rename: async () => null,
    remove: async () => false,
    exportAccount: async accountId => ({account: {id: accountId}, watches: []}),
  }}));
  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (route, options) => fetch(base + route, options);
    const json = (path, cookie, csrf, body, requestOrigin = origin) => request(path, {method: 'POST',
      headers: {cookie, origin: requestOrigin, 'X-Sigil-Csrf': csrf, 'Content-Type': 'application/json'},
      body: JSON.stringify(body)});
    const unauth = await request('/watches');
    assert.equal(unauth.status, 401);
    assert.equal((await request('/monitoring')).status, 401);
    const status = await request('/monitoring', {headers: {cookie: aCookie}});
    assert.equal(status.status, 200);
    assert.match(status.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await status.json(), {mode: 'paused', watches: [], protocolExposure: 'drift-dfx'});
    const historyPath = `/monitoring/watches/${a}`;
    assert.equal((await request(historyPath)).status, 401);
    assert.equal((await request(historyPath, {headers: {cookie: aCookie, origin: 'https://different.test'}})).status, 403);
    const history = await request(historyPath, {headers: {cookie: aCookie}});
    assert.equal(history.status, 200);
    assert.match(history.headers.get('cache-control'), /no-store/);
    assert.equal((await history.json()).watchId, a);
    for (const path of [`${historyPath}?accountId=${a}`, `/monitoring/watches/${b}`, '/monitoring/watches/invalid']) {
      const missing = await request(path, {headers: {cookie: bCookie}});
      assert.equal(missing.status, 404);
      assert.deepEqual(await missing.json(), {error: 'watch_not_found'});
    }
    assert.match(unauth.headers.get('cache-control'), /no-store/);
    const {csrfToken: aCsrf} = await (await request('/session', {headers: {cookie: aCookie}})).json();
    const {csrfToken: bCsrf} = await (await request('/session', {headers: {cookie: bCookie}})).json();
    const dfxPath = `${historyPath}/protocols/drift-dfx`;
    assert.equal((await request(dfxPath)).status,401);
    assert.equal((await request(dfxPath,{headers:{cookie:bCookie}})).status,404);
    assert.deepEqual(await (await request(dfxPath,{headers:{cookie:aCookie}})).json(),{
      watchId:a, optedIn:true, includeHistory:false, latestFresh:true, latest:{state:'no_match'}});
    assert.equal((await json(dfxPath+'/capture',aCookie,aCsrf,{wallet:'not-a-server-wallet'})).status,400);
    assert.equal((await json(dfxPath+'/capture',aCookie,bCsrf,{})).status,403);
    assert.equal((await json(dfxPath+'/capture',aCookie,aCsrf,{},'https://other.example')).status,403);
    assert.deepEqual(dfxCalls,[]);
    assert.equal((await json(dfxPath+'/capture',bCookie,bCsrf,{})).status,404);
    assert.equal((await json(dfxPath+'/capture',aCookie,aCsrf,{})).status,200);
    assert.deepEqual(dfxCalls,[[b,a],[a,a]]);
    const updateDfx = (body) => request(dfxPath, {method:'PATCH',
      headers:{cookie:aCookie,origin,'X-Sigil-Csrf':aCsrf,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await updateDfx({enabled:false,includeHistory:true})).status,400);
    assert.equal((await updateDfx({enabled:true,includeHistory:true})).status,204);
    const dfxArchive = await json(dfxPath+'/export',aCookie,aCsrf,{});
    assert.match(dfxArchive.headers.get('content-disposition'),/^attachment/);
    assert.equal((await dfxArchive.json()).items.length,2);
    const inboxPath = `${historyPath}/inbox`;
    assert.equal((await request(inboxPath, {headers: {cookie: bCookie}})).status, 404);
    const ownInbox = await request(inboxPath, {headers: {cookie: aCookie}});
    assert.equal(ownInbox.status, 200);
    assert.match(ownInbox.headers.get('cache-control'), /no-store/);
    assert.equal((await json(`${inboxPath}/ack`, aCookie, bCsrf, {})).status, 403);
    assert.equal((await json(`${inboxPath}/ack`, aCookie, aCsrf, {cluster: 'devnet', ruleId: 'fixture', version: '1'})).status, 204);
    assert.equal((await json(`${inboxPath}/ack`, aCookie, aCsrf, {cluster: 'devnet', ruleId: 'fixture', version: '0'})).status, 400);
    assert.equal((await json(`${inboxPath}/export`, aCookie, aCsrf, {cursor: null})).status, 200);
    assert.equal((await json(`${inboxPath}/export`, bCookie, bCsrf, {cursor: null})).status, 404);
    assert.equal((await json(`${inboxPath}/export`, aCookie, aCsrf, {cursor: null, accountId: b})).status, 400);
    assert.equal((await request(inboxPath, {method: 'PATCH', headers: {cookie: aCookie, origin, 'X-Sigil-Csrf': aCsrf,
      'Content-Type': 'application/json'}, body: JSON.stringify({optIn: false})})).status, 204);
    const exportPath = `${historyPath}/export`;
    const archive = await json(exportPath, aCookie, aCsrf, {section: 'snapshots'});
    assert.equal(archive.status, 200);
    assert.match(archive.headers.get('cache-control'), /no-store/);
    assert.match(archive.headers.get('content-disposition'), /^attachment/);
    assert.deepEqual(await archive.json(), {watchId: a, section: 'snapshots'});
    assert.equal((await json(exportPath, bCookie, bCsrf, {section: 'snapshots'})).status, 404);
    assert.equal((await json(exportPath, aCookie, bCsrf, {section: 'snapshots'})).status, 403);
    assert.equal((await json(exportPath, aCookie, aCsrf, {section: 'snapshots', cursor: {fence: '99999999999999999999'}})).status, 400);
    assert.equal((await json(exportPath, aCookie, aCsrf, {section: 'snapshots', accountId: b})).status, 400);
    assert.ok(aCsrf && bCsrf && aCsrf !== bCsrf);
    assert.equal((await request('/watches', {headers: {cookie: aCookie, 'sec-fetch-site': 'same-site'}})).status, 403);
    assert.equal((await json('/watches/import', aCookie, aCsrf, {}, 'https://different.test')).status, 403);
    assert.equal((await json('/watches/import', aCookie, bCsrf, {})).status, 403);
    assert.equal(calls.length, 0);
    assert.equal((await request(`/watches?accountId=${a}`, {headers: {cookie: bCookie}})).status, 200);
    assert.deepEqual(calls[0], ['list', b]);
    assert.equal((await json('/watches/import', bCookie, bCsrf, {accountId: a})).status, 400);
    const selection = {consent: {affirmed: true, version: 'cloud-watch-v1'}, watches: [
      {address: '0x' + '1'.repeat(40), chain: 'eip155:1', label: 'Synthetic'},
    ]};
    assert.equal((await json('/watches/import', bCookie, bCsrf, selection)).status, 200);
    assert.equal(calls[1][1], b);
    const exported = await json('/export', bCookie, bCsrf, {});
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition'), /^attachment;/);
    assert.equal((await exported.json()).account.id, b);
    assert.equal((await json('/account/erase', aCookie, aCsrf, {confirmation: 'erase-cloud-account-v1', accountId: b})).status, 400);
    assert.equal((await json('/account/erase', aCookie, bCsrf, {confirmation: 'erase-cloud-account-v1'})).status, 403);
    assert.equal(erased.length, 0);
    const deleted = await json('/account/erase', aCookie, aCsrf, {confirmation: 'erase-cloud-account-v1'});
    assert.equal(deleted.status, 204);
    assert.match(deleted.headers.get('set-cookie'), /HttpOnly.*Max-Age=0/);
    assert.deepEqual(erased, [a]);
    now += 600001;
    assert.equal((await updateDfx({enabled:true,includeHistory:true})).status,403);
    assert.equal((await updateDfx({enabled:false,includeHistory:false})).status,204);
    assert.equal((await json(dfxPath+'/export',aCookie,aCsrf,{})).status,403);
    assert.equal((await json(`${inboxPath}/export`, aCookie, aCsrf, {cursor: null})).status, 403);
    assert.equal((await json(exportPath, aCookie, aCsrf, {section: 'snapshots'})).status, 403);
    assert.equal((await json('/export', bCookie, bCsrf, {})).status, 403);
    assert.equal((await json('/account/erase', bCookie, bCsrf, {confirmation: 'erase-cloud-account-v1'})).status, 403);
    assert.deepEqual(erased, [a]);
    const logout = await json('/logout', bCookie, bCsrf, {});
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get('set-cookie'), /HttpOnly.*Max-Age=0/);
    assert.equal((await request('/watches', {headers: {cookie: bCookie}})).status, 401);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
