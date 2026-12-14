import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {fixturePool, load} from '../p11/verify-watch-store.mjs';
import {syntheticDelegate, syntheticWallets} from './pilot-worker.mjs';
import {readPostRun, runInvocation} from './staging-invocation.mjs';

const tenants = ['d1200000-0000-4000-8000-000000000001', 'd1200000-0000-4000-8000-000000000002'];

export async function verifyPilot(port, workerPassword, appPassword, rulePassword, operatorPassword, sql) {
  assert.equal(sql('SELECT count(*) FROM sigil_cloud.wallet_jobs', 'confirm empty isolated pilot queue'), '0');
  sql('CREATE DATABASE sigil_p12_staging TEMPLATE sigil_p11_staging', 'clone paused fixture for invocation boundary');
  try {
    const {createStagingMonitorPass, createDevnetPilotTransport} = load('../jobs/staging-monitor-pass', '../jobs/devnet-pilot-transport');
    const config = {rpc: {origin: 'https://p12-fixture.example.test', endpoint: 'https://p12-fixture.example.test/rpc'}};
    let calls = 0;
    const deps = {
      openPool: () => fixturePool(port, workerPassword, 'sigil_cloud_worker', 'sigil_p12_staging'),
      createTransport: settings => createDevnetPilotTransport(settings, async () => {calls++; throw new Error('fixture_rpc_unexpected');}),
      createPass: createStagingMonitorPass,
    };
    const report = await runInvocation(config, deps);
    assert.equal(report.kind, 'p12_staging_pass_returned');
    assert.ok(Object.values(report.counts).every(value => value === 0));
    assert.deepEqual(report.postRun, {cadenceEnabled: false, providerEnabled: false, coolingDown: false,
      ready: 0, delayed: 0, leased: 0, expired: 0, dead: 0});
    assert.equal(calls, 0);
    await assert.rejects(() => runInvocation(config, {...deps,
      openPool: () => fixturePool(port, workerPassword, 'sigil_cloud_worker'),
    }), /p12_database_identity_refused/);
    console.log('P12 detached invocation: actual PostgreSQL identity, paused pass and wrong database refusal passed.');
  } finally {sql('DROP DATABASE sigil_p12_staging', 'remove paused invocation fixture');}
  const app = fixturePool(port, appPassword, 'sigil_cloud_app');
  const worker = fixturePool(port, workerPassword, 'sigil_cloud_worker');
  const rules = fixturePool(port, rulePassword, 'sigil_cloud_rule_writer');
  const operator = fixturePool(port, operatorPassword, 'sigil_test_p12_operator');
  const children = [];
  const {createCloudWatchStore, createWalletJobQueue, createMonitoringStatus, createStagingCadence, createProviderBudget, createThreatFanout} =
    load('watch-store', '../jobs/wallet-queue', '../jobs/monitoring-status', '../jobs/staging-cadence', '../jobs/provider-budget', '../jobs/threat-fanout');
  const store = createCloudWatchStore(() => app.connect());
  const query = (statement, params) => worker.query(statement, params);
  const queue = createWalletJobQueue(query, {requireCadence: true});
  const now = Date.now();
  const tick = createStagingCadence(() => worker.connect(), () => now);
  const tomorrow = createStagingCadence(() => worker.connect(), () => now + 86_400_000);
  let position = 0;
  function start(phase, clock = now) {
    const child = fork(fileURLToPath(new URL('./pilot-worker.mjs', import.meta.url)), [], {stdio: ['ignore','ignore','inherit','ipc']});
    const exit = once(child, 'exit');
    children.push({child, exit});
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('P12 fixture child timed out')), 45000);
      child.once('message', value => {clearTimeout(timer); resolve(value);});
      child.once('error', error => {clearTimeout(timer); reject(error);});
      child.once('exit', code => {clearTimeout(timer); reject(new Error(`P12 fixture child exited before reply (${code})`));});
    });
    child.send({port, workerPassword, phase, clock});
    return {child, response, exit};
  }
  try {
    for (const [index, tenant] of tenants.entries()) {
      sql(`INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES
        ('${tenant}','https://p12-pilot.example.test','synthetic-${index}')`, 'provision isolated pilot tenant');
      const cohort = syntheticWallets().slice(index * 50, (index + 1) * 50);
      for (let offset = 0; offset < cohort.length; offset += 20) {
        await store.importSelected(tenant, {
          consent: {affirmed: true, version: store.consentVersion},
          watches: cohort.slice(offset, offset + 20).map(address => ({address, chain: 'solana:devnet', label: 'Synthetic pilot'})),
        });
      }
      for (const watch of await store.list(tenant)) {
        assert.match(watch.id, /^[0-9a-f-]{36}$/);
        sql(`INSERT INTO sigil_cloud.staging_monitor_cohort(position,watch_id) VALUES (${++position},'${watch.id}')`, 'enroll explicit synthetic cohort');
      }
    }
    assert.equal(await tick(), 0, 'staging cadence defaults paused');
    sql('UPDATE sigil_cloud.provider_budgets SET enabled=true; UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true',
      'enable both detached synthetic cadence gates');
    const concurrent = await Promise.all([tick(),tick()]);
    assert.equal(concurrent[0] + concurrent[1], 100, 'duplicate daily triggers share the same generation');
    assert.equal((await readPostRun(query)).ready, 100);
    assert.equal(await tick(), 0);
    sql('UPDATE sigil_cloud.staging_monitor_cadence SET enabled=false', 'pause dispatcher with jobs already queued');
    assert.deepEqual(await queue.claim(1), [], 'paused cadence must not claim existing queued work');
    const denied = start('drain');
    assert.deepEqual(await denied.response, {kind: 'drained', stored: 0, rpcCalls: 0});
    assert.equal((await denied.exit)[0], 0);
    sql('UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true', 'resume the isolated dispatcher');
    const publisher = createThreatFanout(() => rules.connect(), query);
    const {createInboxStore, createLocalInboxMonitorPass} = load('../alerts/inbox-store', '../jobs/staging-monitor-pass');
    const inbox = createInboxStore(() => app.connect());
    const target = (await store.list(tenants[0])).find(watch => watch.address === syntheticWallets()[0]);
    assert.ok(target);
    assert.equal(await inbox.setOptIn(tenants[0], target.id, true), true);
    let unexpectedCalls = 0;
    const inboxPass = createLocalInboxMonitorPass(() => worker.connect(), async () => {
      unexpectedCalls++;
      throw new Error('unexpected_rpc');
    }, () => now);
    assert.equal(await publisher.accept({id: 'synthetic-pilot-rule', cluster: 'devnet', sequence: '1',
      state: 'confirmed', delegates: [syntheticDelegate()]}), true);
    const interrupted = start('interrupt');
    const lost = await interrupted.response;
    assert.equal(lost.kind, 'claimed');
    assert.match(lost.watchId, /^[0-9a-f-]{36}$/);
    assert.equal(lost.fence, '1');
    assert.equal(interrupted.child.kill(), true);
    const [crashCode, signal] = await interrupted.exit;
    assert.ok(signal || crashCode !== 0, 'worker was actually terminated');
    assert.equal(sql(`SELECT state FROM sigil_cloud.wallet_jobs WHERE watch_id='${lost.watchId}'`, 'crash left a durable lease'), 'leased');
    let backlog = await readPostRun(query);
    assert.equal(backlog.ready, 99);
    assert.equal(backlog.leased, 1);
    sql(`UPDATE sigil_cloud.wallet_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE watch_id='${lost.watchId}'`,
      'advance isolated fixture lease clock after actual crash');
    backlog = await readPostRun(query);
    assert.equal(backlog.leased, 0);
    assert.equal(backlog.expired, 1);
    sql('UPDATE sigil_cloud.provider_budgets SET enabled=true,unit_cap=300,window_start=clock_timestamp(),units=0,blocked_until=NULL',
      'open one measured synthetic budget window');
    const diagnostic = await worker.connect();
    let claimPlan;
    try {
      await diagnostic.query('BEGIN');
      const measuredQueue = createWalletJobQueue(async (statement, params) => {
        const {rows} = await diagnostic.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + statement, params);
        [claimPlan] = rows[0]['QUERY PLAN'];
        return {rows: []};
      }, {requireCadence: true});
      await measuredQueue.claim(5);
    } finally {
      try { await diagnostic.query('ROLLBACK'); } finally { diagnostic.release(); }
    }
    const nodes = root => [root, ...(root.Plans ?? []).flatMap(nodes)];
    const planNodes = nodes(claimPlan.Plan);
    assert.ok(planNodes.some(node => node['Node Type'] === 'Limit' && node['Actual Rows'] === 5));
    assert.ok(planNodes.some(node => node['Node Type'] === 'LockRows'));
    const queueAccess = [...new Set(planNodes.filter(node => node['Relation Name'] === 'wallet_jobs')
      .map(node => [node['Node Type'], node['Index Name']].filter(Boolean).join(' ')))];
    assert.ok(queueAccess.length > 0);
    assert.equal(sql("SELECT count(*) FROM sigil_cloud.wallet_jobs WHERE state='leased'", 'verify diagnostic rollback'), '1');
    const begin = performance.now();
    const a = start('drain');
    const b = start('drain');
    const drains = await Promise.all([a.response, b.response]);
    for (const result of drains) assert.equal(result.kind, 'drained', JSON.stringify(result));
    for (const process of [a, b]) assert.equal((await process.exit)[0], 0);
    assert.equal(drains.reduce((n, result) => n + result.stored, 0), 100);
    assert.equal(drains.reduce((n, result) => n + result.rpcCalls, 0), 300);
    assert.equal(sql('SELECT units FROM sigil_cloud.provider_budgets', 'check actual debit'), '300');
    assert.equal(sql("SELECT count(*) FROM sigil_cloud.wallet_jobs WHERE state='done'", 'verify 100 unique completions'), '100');
    assert.equal(sql(`SELECT fence FROM sigil_cloud.wallet_snapshots WHERE watch_id='${lost.watchId}'`, 'verify recovered fence'), '2');
    const status = createMonitoringStatus(() => app.connect(), 'synthetic_pilot');
    for (const tenant of tenants) {
      const {watches} = await status(tenant);
      assert.equal(watches.length, 50);
      assert.ok(watches.every(w => w.lastSuccessAt && w.state === 'current'));
    }
    const finish = start('drain');
    assert.deepEqual(await finish.response, {kind: 'drained', stored: 0, rpcCalls: 0});
    assert.equal((await finish.exit)[0], 0);
    assert.equal(sql('SELECT count(*) FROM sigil_cloud.delegate_snapshot_inbox', 'verify worker pass drained snapshots'), '0');
    assert.equal(sql("SELECT count(*) FROM sigil_cloud.delegate_exposure_outbox WHERE threat_id='synthetic-pilot-rule' AND event_kind='opened'",
      'verify one internal matched event without delivery'), '1');
    assert.equal(sql('SELECT count(*) FROM sigil_cloud.inbox_items', 'default pass never materializes inbox'), '0');
    sql('UPDATE sigil_cloud.staging_monitor_cadence SET enabled=false', 'pause before opted-in local inbox pass');
    assert.equal((await inboxPass()).inboxRecorded, 0);
    sql('UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true', 'resume the opted-in local inbox pass');
    assert.equal((await inboxPass()).inboxRecorded, 1);
    assert.equal((await inboxPass()).inboxRecorded, 0);
    assert.equal(unexpectedCalls, 0);
    assert.deepEqual((await inbox.read(tenants[0], target.id)).items.map(item => item.kind), ['match_observed']);
    assert.equal(await inbox.read(tenants[1], target.id), null);
    console.log('P13 local runner: default off, paused off, opted-in notice, replay and tenant boundary passed.');
    const [medianLag, p95Lag, maxLag] = sql(`WITH durations AS (
      SELECT extract(epoch FROM s.captured_at-j.due_at)*1000 AS ms
      FROM sigil_cloud.wallet_snapshots s JOIN sigil_cloud.wallet_jobs j USING (watch_id))
      SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms)),
        round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)), round(max(ms)) FROM durations`,
      'measure synthetic queue lag distribution').split('|').map(Number);
    assert.ok(Number.isFinite(medianLag) && medianLag >= 0 && medianLag <= p95Lag && p95Lag <= maxLag);
    const firstElapsed = Math.round(performance.now() - begin);
    sql('BEGIN; UPDATE sigil_cloud.staging_monitor_cadence SET enabled=false; UPDATE sigil_cloud.provider_budgets SET enabled=false; COMMIT;',
      'pause isolated dispatcher and provider together');
    assert.equal(await tomorrow(), 0);
    assert.deepEqual(await queue.claim(1), []);
    assert.equal(await createProviderBudget(query).reserveSolanaScan(), false);
    assert.equal(sql('SELECT count(*) FROM sigil_cloud.wallet_snapshots', 'pause leaves observations intact'), '100');
    const optedOut = (await store.list(tenants[0]))[0];
    assert.equal(await store.remove(tenants[0], optedOut.id), true);
    sql('BEGIN; UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true; UPDATE sigil_cloud.provider_budgets SET enabled=true; COMMIT;',
      'resume only the isolated pilot');
    assert.equal(await tomorrow(), 99);
    assert.equal(await tomorrow(), 0);
    assert.equal(await tick(), 0, 'previous UTC day cannot replace the next generation');
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.wallet_jobs WHERE watch_id='${optedOut.id}'`, 'verify opt-out does not resume'), '0');
    const [duringPause] = await queue.claim(1);
    assert.ok(duringPause);
    const control = await operator.connect();
    const publishing = await worker.connect();
    let latePublication;
    const pauseSnapshot = {legacySlot: 501, token2022Slot: 501,
      evidence: {version: 'solana-ordinary-delegates-v1', delegates: []}};
    try {
      await control.query('BEGIN');
      const [{pid: ownerPid}] = (await control.query('SELECT pg_backend_pid() AS pid')).rows;
      assert.ok(Number.isSafeInteger(ownerPid));
      await control.query("UPDATE sigil_cloud.staging_monitor_cadence SET enabled=false WHERE profile='solana-staging'");
      await control.query("UPDATE sigil_cloud.provider_budgets SET enabled=false WHERE profile='solana-staging'");
      const [{pid}] = (await publishing.query('SELECT pg_backend_pid() AS pid')).rows;
      assert.ok(Number.isSafeInteger(pid));
      const connectionQueue = createWalletJobQueue((statement, params) => publishing.query(statement, params), {requireCadence: true});
      let settled = false;
      latePublication = connectionQueue.publishSolanaSnapshot(duringPause, pauseSnapshot)
        .then(value => ({value}), error => ({error})).finally(() => {settled = true;});
      let waiting = false;
      for (let attempt = 0; attempt < 20 && !settled; attempt++) {
        waiting = sql(`SELECT ${ownerPid}=ANY(pg_blocking_pids(${pid}))`, 'observe publish blocked by operator') === 't';
        if (waiting) break;
        await delay(10);
      }
      assert.ok(waiting, 'a staged publication must wait behind the cadence control row');
      await control.query('COMMIT');
    } finally {
      try { await control.query('ROLLBACK'); } finally {
        control.release();
        await latePublication;
        publishing.release();
      }
    }
    assert.deepEqual(await latePublication, {value: false});
    assert.equal(sql(`SELECT legacy_slot FROM sigil_cloud.wallet_snapshots WHERE watch_id='${duringPause.watchId}'`,
      'verify racing publication did not advance snapshot'), '500');
    assert.equal(await queue.authorizedSolanaTarget(duringPause), null);
    assert.equal(await queue.publishSolanaSnapshot(duringPause, pauseSnapshot), false);
    sql(`BEGIN;
      UPDATE sigil_cloud.wallet_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE watch_id='${duringPause.watchId}';
      UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true;
      UPDATE sigil_cloud.provider_budgets SET enabled=true,window_start=clock_timestamp(),units=0; COMMIT;`,
      'simulate next approved synthetic provider window after pause');
    const next = start('drain-invocation', now + 86_400_000);
    assert.deepEqual(await next.response, {kind: 'drained', stored: 99, rpcCalls: 297, passes: 3, stopReason: 'no_progress'});
    assert.equal((await next.exit)[0], 0);
    assert.equal(sql('SELECT units FROM sigil_cloud.provider_budgets', 'check next generation debit'), '297');
    assert.equal((await readPostRun(query)).ready, 0);
    sql('BEGIN; UPDATE sigil_cloud.staging_monitor_cadence SET enabled=false; UPDATE sigil_cloud.provider_budgets SET enabled=false; COMMIT;',
      'close the synthetic pilot');
    console.log(`P12 headless synthetic pilot: 100 wallets, 300 RPC units, 2 fresh workers after process termination, ${firstElapsed}ms first-generation drain/verification; queue-to-snapshot p50/p95/max: ${medianLag}/${p95Lag}/${maxLag}ms.`);
    console.log(`P12 synthetic claim plan (rolled back): batch 5, ${claimPlan['Execution Time']}ms, shared hits/reads ${claimPlan.Plan['Shared Hit Blocks']}/${claimPlan.Plan['Shared Read Blocks']}, wallet_jobs access: ${queueAccess.join(', ')}.`);
    console.log('P12 staged daily cadence: duplicate ticks fenced, paused claims and late publication refused, next UTC generation completed 99 retained watches, opt-out stayed off.');
  } finally {
    for (const {child} of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.allSettled(children.map(({exit}) => exit));
    await Promise.all([app.end(), worker.end(), rules.end(), operator.end()]);
  }
}
