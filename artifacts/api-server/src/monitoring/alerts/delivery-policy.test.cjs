const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');

function load() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/delivery-policy.ts`],
    bundle: true, platform: 'node', format: 'cjs', write: false});
  const module = {exports: {}};
  new Function('module', bundle.text)(module);
  return module.exports;
}

const date = Date.parse;
const now = date('2026-10-25T00:15:00Z');
const quietHours = {timeZone: 'Europe/Berlin', startMinute: 22 * 60, endMinute: 2 * 60 + 30};
const context = {enabled: true, optedIn: true, destinationCurrent: true, current: true, comparableFresh: true,
  acknowledged: false, critical: false, allowCriticalOverride: false, allowReminder: false, kind: 'match_observed', quietHours: null};
const initial = {phase: 'initial', attempts: 0, dueAt: now, expiresAt: now + 72 * 3600_000};

test('quiet-hour wall time handles both DST folds and skips a nonexistent boundary', () => {
  const {nextAllowedAt} = load();
  assert.equal(nextAllowedAt(now, quietHours), date('2026-10-25T00:30:00Z'));
  assert.equal(nextAllowedAt(date('2026-10-25T01:15:00Z'), quietHours), date('2026-10-25T01:30:00Z'));
  assert.equal(nextAllowedAt(date('2026-03-29T00:45:00Z'), quietHours), date('2026-03-29T01:00:00Z'));
  assert.equal(nextAllowedAt(now, {...quietHours, timeZone: '+02:00'}), null);
  assert.equal(nextAllowedAt(now, {...quietHours, startMinute: 1440}), null);
  assert.equal(nextAllowedAt(now, {...quietHours, endMinute: quietHours.startMinute}), null);
  assert.equal(nextAllowedAt(now, {timeZone: 'UTC', startMinute: 0, endMinute: 60}), now + 45 * 60_000);
});

test('pause, opt-out, destination rotation, stale match and supersession fail closed', () => {
  const {decideSyntheticDelivery: decide} = load();
  for (const key of ['enabled', 'optedIn', 'destinationCurrent', 'current', 'comparableFresh']) {
    assert.equal(decide(initial, {...context, [key]: false}, now).action, 'cancel');
  }
  assert.equal(decide({...initial, phase: 'injected'}, context, now).action, 'cancel');
  assert.equal(decide(initial, {...context, kind: '<img src=x>'}, now).action, 'cancel');
  assert.equal(decide(initial, {...context, quietHours: {...quietHours, timeZone: 'invalid'}}, now).action, 'cancel');
  assert.deepEqual(decide(initial, {...context, quietHours}, now),
    {action: 'wait', dueAt: date('2026-10-25T00:30:00Z')});
  assert.equal(decide(initial, {...context, quietHours, critical: true, allowCriticalOverride: true}, now).action, 'attempt');
  assert.equal(decide({...initial, attempts: 1}, {...context, quietHours, critical: true, allowCriticalOverride: true}, now).action, 'wait');
  assert.equal(decide(initial, {...context, kind: 'rule_retracted', comparableFresh: false}, now).action, 'attempt');
  assert.equal(decide(initial, {...context, kind: 'rule_retracted', current: false}, now).action, 'cancel');
});

test('a finite retry sequence records failure and never retries unknown outcomes', () => {
  const {settleSyntheticAttempt: settle, decideSyntheticDelivery: decide} = load();
  assert.deepEqual(settle(initial, 'unknown', now), {state: 'failed', reason: 'unknown'});
  assert.deepEqual(settle(initial, 'rejected_permanently', now), {state: 'failed', reason: 'rejected_permanently'});
  assert.deepEqual(settle(initial, 'injected', now), {state: 'failed', reason: 'unknown'});
  const second = settle(initial, 'rejected_temporarily', now).job;
  assert.equal(second.dueAt, now + 5 * 60_000);
  assert.equal(decide(second, context, second.dueAt - 1).action, 'wait');
  assert.equal(decide(second, {...context, optedIn: false}, second.dueAt).action, 'cancel');
  const third = settle(second, 'rejected_temporarily', second.dueAt).job;
  assert.equal(third.dueAt - second.dueAt, 30 * 60_000);
  assert.deepEqual(settle(third, 'rejected_temporarily', third.dueAt), {state: 'failed', reason: 'retry_limit'});
  assert.deepEqual(settle({...initial, expiresAt: now + 1}, 'rejected_temporarily', now), {state: 'failed', reason: 'expired'});
});

test('only one reminder follows an explicitly critical, unacknowledged current match', () => {
  const {settleSyntheticAttempt: settle, decideSyntheticDelivery: decide} = load();
  const critical = {...context, critical: true, allowReminder: true};
  assert.deepEqual(settle(initial, 'accepted', now), {state: 'accepted', deliveredAt: now});
  const result = settle(initial, 'accepted', now, critical);
  const reminder = result.reminder;
  assert.equal(reminder.phase, 'reminder');
  assert.equal(reminder.dueAt, now + 24 * 3600_000);
  assert.equal(decide(reminder, critical, reminder.dueAt - 1).action, 'wait');
  for (const changes of [{acknowledged: true}, {current: false}, {comparableFresh: false}, {kind: 'attribution_corrected'},
    {critical: false}, {allowReminder: false}]) {
    assert.equal(decide(reminder, {...critical, ...changes}, reminder.dueAt).action, 'cancel');
  }
  assert.deepEqual(settle(reminder, 'accepted', reminder.dueAt, critical),
    {state: 'accepted', deliveredAt: reminder.dueAt});
});

test('synthetic retry is held through quiet hours and a later unsubscribe prevents another attempt', () => {
  const {decideSyntheticDelivery: decide, settleSyntheticAttempt: settle} = load();
  let calls = 0;
  const transport = () => {calls++; return 'rejected_temporarily';};
  const tick = (job, at, optedIn) => {
    const decision = decide(job, {...context, quietHours, optedIn}, at);
    return decision.action === 'attempt' ? settle(job, transport(), at) : decision;
  };
  assert.equal(tick(initial, now, true).action, 'wait');
  const retry = tick(initial, date('2026-10-25T00:58:00Z'), true).job;
  assert.deepEqual(tick(retry, retry.dueAt, true), {action: 'wait', dueAt: date('2026-10-25T01:30:00Z')});
  assert.deepEqual(tick(retry, date('2026-10-25T01:30:00Z'), false), {action: 'cancel'});
  assert.equal(calls, 1);
});
