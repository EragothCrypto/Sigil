import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {fixturePool, load} from '../p11/verify-watch-store.mjs';

const account = '13000000-0000-4000-8000-000000000005';
const watch = '13000000-0000-4000-8000-000000000006';
const role = 'sigil_cloud_delivery_rehearsal';
const claim = 'SELECT * FROM sigil_cloud.claim_delivery_rehearsal()';
const finish = 'SELECT sigil_cloud.finish_delivery_rehearsal($1,$2,$3,$4) AS applied';
const otherAccount = 'dddddddd-0000-4000-8000-000000000004';

async function verifyDeliveryHttp(port, sessionPassword, app, plain, rehearsal, preview) {
  const sessionPool = fixturePool(port, sessionPassword, 'sigil_cloud_session');
  const {createCloudWatchStore, createCloudSessionStore, createCloudSessions, CLOUD_SESSION_COOKIE, createCloudWatchRouter} =
    load('watch-store', 'session-store', 'session', 'watch-router');
  const sessions = createCloudSessions(createCloudSessionStore((query, params) => sessionPool.query(query, params)));
  const express = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url))('express');
  const origin = 'https://sigil-p13.test';
  const store = createCloudWatchStore(() => app.connect());
  const web = express();
  web.use('/plain', createCloudWatchRouter({origin, sessions, store, inbox: plain}));
  web.use('/rehearsal', createCloudWatchRouter({origin, sessions, store, inbox: rehearsal}));
  let server;
  try {
    server = await new Promise((resolve, reject) => {
      const fixture = web.listen(0, '127.0.0.1', () => resolve(fixture));
      fixture.once('error', reject);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const path = `/monitoring/watches/${watch}/inbox`;
    const request = (suffix, headers = {}, method = 'GET', body) => fetch(base + suffix, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    const cookieFor = async id => `${CLOUD_SESSION_COOKIE}=${(await sessions.issue(id, Date.now())).token}`;
    const owner = await cookieFor(account);
    const other = await cookieFor(otherAccount);
    assert.equal((await request('/rehearsal' + path)).status, 401);
    assert.equal((await request('/rehearsal/session', {cookie: other})).status, 200);
    assert.equal((await request('/rehearsal' + path, {cookie: other})).status, 404);
    assert.equal((await request('/rehearsal' + path, {cookie: owner, origin: 'https://p13-untrusted.test'})).status, 403);
    const ordinaryResponse = await request('/plain' + path, {cookie: owner});
    assert.equal(ordinaryResponse.status, 200);
    assert.equal(Object.hasOwn((await ordinaryResponse.json()).items[0], 'rehearsalFailures'), false);
    const response = await request('/rehearsal' + path, {cookie: owner});
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.match(response.headers.get('vary'), /Cookie/i);
    assert.deepEqual(await response.json(), preview);
    const session = await request('/rehearsal/session', {cookie: owner});
    assert.equal(session.status, 200);
    const {csrfToken} = await session.json();
    const headers = {cookie: owner, origin, 'X-Sigil-Csrf': csrfToken, 'Content-Type': 'application/json'};
    const archive = await request('/rehearsal' + path + '/export', headers, 'POST', {cursor: null});
    assert.equal(archive.status, 200);
    assert.equal(Object.hasOwn((await archive.json()).items[0], 'rehearsalFailures'), false);
    const key = {cluster: 'devnet', ruleId: 'synthetic-race', version: '1'};
    assert.equal((await request('/rehearsal' + path + '/ack', {...headers, 'X-Sigil-Csrf': ''}, 'POST', key)).status, 403);
    assert.equal((await request('/rehearsal' + path + '/ack', headers, 'POST', key)).status, 204);
    const readAgain = await request('/rehearsal' + path, {cookie: owner});
    const item = (await readAgain.json()).items[0];
    assert.ok(item.acknowledgedAt);
    assert.equal(item.state, preview.items[0].state);
    assert.deepEqual(item.rehearsalFailures, preview.items[0].rehearsalFailures);
    console.log('P13 HTTP rehearsal: real cookie and database tenant boundaries, no-store, CSRF, acknowledgement and export separation passed.');
  } finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await sessionPool.end();
  }
}

export async function verifyDeliveryRace(port, appPassword, sessionPassword, sql) {
  const password = randomBytes(32).toString('hex');
  const {decideSyntheticDelivery, settleSyntheticAttempt, createInboxStore} = load('../alerts/delivery-policy', '../alerts/inbox-store');
  const open = () => fixturePool(port, password, role);
  const app = fixturePool(port, appPassword, 'sigil_cloud_app');
  let runner = open();
  function seed(version) {
    sql(`INSERT INTO sigil_cloud.inbox_items(watch_id,cluster,threat_id,version,kind,observed_at)
      VALUES ('${watch}','devnet','synthetic-race',${version},'match_observed',statement_timestamp());
      INSERT INTO sigil_cloud.delivery_rehearsal_jobs(watch_id,threat_id,version,due_at,expires_at)
      VALUES ('${watch}','synthetic-race',${version},statement_timestamp(),statement_timestamp()+interval '1 day');`,
    'seed one synthetic delivery job');
  }
  try {
    sql(`ALTER ROLE ${role} LOGIN PASSWORD '${password}';
      INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES ('${account}','https://p13.example.test','race');
      INSERT INTO sigil_cloud.watches(id,account_id,chain,address,label,consent_version)
      VALUES ('${watch}','${account}','solana:devnet','11111111111111111111111111111111','Synthetic race','cloud-watch-v1');
      INSERT INTO sigil_cloud.inbox_opt_ins(watch_id) VALUES ('${watch}');`, 'prepare isolated rehearsal roles and records');
    seed(1);
    const first = await runner.connect();
    try {
      await first.query('BEGIN');
      const {rows} = await first.query(claim);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].attempt, 1);
      assert.deepEqual((await runner.query(claim)).rows, [], 'independent connection must skip the locked job');
      await first.query('COMMIT');
    } finally {
      try {await first.query('ROLLBACK');} finally {first.release();}
    }
    await runner.end();
    runner = open();
    assert.deepEqual((await runner.query(claim)).rows, [], 'new pool cannot claim the committed in-flight job');
    sql("UPDATE sigil_cloud.delivery_rehearsal_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE threat_id='synthetic-race'",
      'simulate stopped worker after the job was committed');
    assert.equal((await runner.query('SELECT sigil_cloud.reap_delivery_rehearsal(1) AS reaped')).rows[0].reaped, 1);
    assert.deepEqual((await runner.query(claim)).rows, [], 'unknown acceptance remains terminal after the lease expires');
    assert.equal(sql(`SELECT outcome FROM sigil_cloud.delivery_rehearsal_attempts a
      JOIN sigil_cloud.delivery_rehearsal_jobs j ON j.id=a.job_id WHERE j.watch_id='${watch}'`, 'read durable failure'), 'unknown');
    const ordinary = createInboxStore(() => app.connect());
    const rehearsal = createInboxStore(() => app.connect(), {deliveryRehearsal: true});
    const plain = await ordinary.read(account, watch);
    assert.equal(Object.hasOwn(plain.items[0], 'rehearsalFailures'), false);
    const preview = await rehearsal.read(account, watch);
    assert.deepEqual(preview.items[0].rehearsalFailures, [{phase: 'initial', reason: 'unknown'}]);
    assert.equal(preview.items[0].state, plain.items[0].state);
    assert.deepEqual({...preview.items[0], rehearsalFailures: undefined}, {...plain.items[0], rehearsalFailures: undefined});
    assert.equal(await rehearsal.read(otherAccount, watch), null);
    await verifyDeliveryHttp(port, sessionPassword, app, ordinary, rehearsal, preview);

    seed(2);
    const now = Date.now();
    const context = {enabled: true, optedIn: true, destinationCurrent: true, current: true, comparableFresh: true,
      acknowledged: false, critical: false, allowCriticalOverride: false, allowReminder: false,
      kind: 'match_observed', quietHours: null};
    const job = {phase: 'initial', attempts: 0, dueAt: now, expiresAt: now+60_000};
    assert.deepEqual(decideSyntheticDelivery(job, context, now), {action: 'attempt'});
    const {rows: [running]} = await runner.query(claim);
    assert.equal(running.version, '2');
    const result = settleSyntheticAttempt(job, 'accepted', now, context);
    assert.equal(result.state, 'accepted');
    const optOut = await app.connect();
    const complete = await runner.connect();
    let pending;
    try {
      await optOut.query('BEGIN');
      await optOut.query("SELECT set_config('sigil_cloud.account_id',$1,true)", [account]);
      const {rows: [removed]} = await optOut.query('SELECT sigil_cloud.set_own_inbox_opt_in($1,false) AS opted_out', [watch]);
      assert.equal(removed.opted_out, true);
      const {rows: [{pid}]} = await complete.query('SELECT pg_backend_pid() AS pid');
      pending = complete.query(finish, [running.job_id,running.attempt,result.state,null])
        .then(value => ({value}), error => ({error}));
      let blocking = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        const {rows: [state]} = await optOut.query('SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS blocked', [pid]);
        if (state.blocked) {blocking = true; break;}
        await delay(10);
      }
      assert.equal(blocking, true, 'late settlement actually waits behind uncommitted opt-out');
      await optOut.query('COMMIT');
      const {value, error} = await pending;
      if (error) throw error;
      assert.deepEqual(value.rows, [{applied: false}]);
    } finally {
      try {await optOut.query('ROLLBACK');} finally {optOut.release(); await pending; complete.release();}
    }
    assert.deepEqual((await runner.query(claim)).rows, []);
    assert.equal(sql('SELECT count(*) FROM sigil_cloud.delivery_rehearsal_attempts', 'confirm opt-out erases even late attempts'), '0');
    assert.deepEqual((await rehearsal.read(account, watch)).items, []);
    console.log('P13 synthetic delivery race: duplicate claim refused, reconnect preserved unknown outcome, pending opt-out fenced late settlement.');
  } finally {
    await Promise.all([runner.end(), app.end()]);
    sql(`DELETE FROM sigil_cloud.accounts WHERE id='${account}'; ALTER ROLE ${role} NOLOGIN PASSWORD NULL;`, 'remove synthetic delivery race fixture');
  }
}
