import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseInvocation, runInvocation} from './staging-invocation.mjs';

const env = {
  SIGIL_P12_MODE: 'approved-isolated-staging',
  SIGIL_P12_DATABASE_URL: 'postgresql://sigil_cloud_worker:secret@staging.example.test/sigil_p12_staging?sslmode=verify-full',
  SIGIL_P12_RPC_ORIGIN: 'https://rpc.example.test',
  SIGIL_P12_RPC_ENDPOINT: 'https://rpc.example.test/devnet?api-key=secret',
};
const identity = {database: 'sigil_p12_staging', role: 'sigil_cloud_worker', login: 'sigil_cloud_worker', privileged: false};
const postRun = {cadenceEnabled: true, providerEnabled: true, coolingDown: false, ready: 2, delayed: 3, leased: 4, expired: 1, dead: 0};
const mockQuery = (actual = identity) => async sql => ({rows: [sql.includes('current_database()') ? actual : {...postRun, private: 'omit'}]});

test('the explicit invocation fails closed on wrong mode, database, TLS, role and arguments', () => {
  assert.throws(() => parseInvocation([], env), /p12_invocation_refused/);
  assert.throws(() => parseInvocation(['--once', 'extra'], env), /p12_invocation_refused/);
  assert.throws(() => parseInvocation(['--once'], {DATABASE_URL: env.SIGIL_P12_DATABASE_URL}), /p12_invocation_refused/);
  for (const value of ['sslmode=require', 'sslmode=verify-full&options=-crole%3Dpostgres', '']) {
    assert.throws(() => parseInvocation(['--once'], {...env,
      SIGIL_P12_DATABASE_URL: env.SIGIL_P12_DATABASE_URL.split('?')[0] + '?' + value}), /invalid_p12_database/);
  }
  for (const [match, replacement] of [['sigil_p12_staging', 'production'], ['sigil_cloud_worker', 'postgres']]) {
    assert.throws(() => parseInvocation(['--once'], {...env,
      SIGIL_P12_DATABASE_URL: env.SIGIL_P12_DATABASE_URL.replace(match, replacement)}), /invalid_p12_database/);
  }
  assert.equal(parseInvocation(['--once'], env).rpc.origin, env.SIGIL_P12_RPC_ORIGIN);
});

test('live database identity must match before processing; report contains only bounded counters', async () => {
  const config = parseInvocation(['--once'], env);
  let runs = 0;
  let shutdowns = 0;
  const deps = actual => ({
    createTransport: () => 'trusted-transport',
    openPool: () => ({query: mockQuery(actual), end: async () => {shutdowns++;}}),
    createPass: (_connect, transport) => async () => {
      assert.equal(transport, 'trusted-transport');
      runs++;
      return {queued: 0, stored: runs === 1 ? 1 : 0, deferred: 0, retried: 0, skipped: 0, failed: 0, correlations: 0, extra: 'private'};
    },
  });
  for (const actual of [{...identity, privileged: true}, {...identity, login: 'postgres'}, {...identity, database: 'production'}]) {
    await assert.rejects(() => runInvocation(config, deps(actual)), /p12_database_identity_refused/);
  }
  assert.equal(runs, 0);
  const result = await runInvocation(config, deps(identity));
  assert.equal(runs, 2);
  assert.equal(shutdowns, 4);
  assert.equal(result.counts.stored, 1);
  assert.equal(result.counts.extra, undefined);
  assert.match(result.generation, /^\d+$/);
  assert.deepEqual(result.postRun, postRun);
});

test('a single invocation drains multiple finite passes and stops on no progress or the pass limit', async () => {
  const config = parseInvocation(['--once'], env);
  const summary = {queued: 0, stored: 0, deferred: 0, retried: 0, skipped: 0, failed: 0, correlations: 0};
  const invoke = async results => {
    let calls = 0;
    const report = await runInvocation(config, {
      createTransport: () => null,
      openPool: () => ({query: mockQuery(), end: async () => {}}),
      createPass: () => async () => ({...summary, ...results[calls++]}),
    });
    return {report, calls};
  };
  const drained = await invoke([{queued: 100, stored: 50}, {stored: 50}, {}]);
  assert.equal(drained.calls, 3);
  assert.equal(drained.report.passes, 3);
  assert.equal(drained.report.counts.stored, 100);
  assert.equal(drained.report.stopReason, 'no_progress');
  const paused = await invoke([{deferred: 5}, {stored: 10}]);
  assert.equal(paused.calls, 1);
  assert.equal(paused.report.counts.deferred, 5);
  const capped = await invoke([{stored: 2}, {stored: 1}, {stored: 1}, {stored: 1}]);
  assert.equal(capped.calls, 3);
  assert.equal(capped.report.stopReason, 'pass_limit');
});
