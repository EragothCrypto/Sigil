const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load() {
  const exports = {};
  const source = readFileSync(`${__dirname}/session.ts`, 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022}}).outputText, {exports, require, Buffer});
  return exports;
}

const account = 'aaaaaaaa-0000-4000-8000-000000000001';
const now = 1800000000000;

test('opaque sessions store only a lookup digest, validate a session-bound CSRF proof, and can be revoked', async () => {
  const {createCloudSessions, CLOUD_SESSION_COOKIE, cloudSessionCookie, readCloudSessionCookie} = load();
  const records = new Map();
  let time = now;
  const sessions = createCloudSessions({
    save: async (key, value) => records.set(key, value),
    find: async key => records.get(key) ?? null,
    revoke: async key => records.delete(key),
  }, () => time);
  const issued = await sessions.issue(account, now);
  assert.match(issued.token, /^[a-zA-Z0-9_-]{43}$/);
  assert.equal(records.has(issued.token), false);
  assert.equal(JSON.stringify([...records.values()]).includes(issued.token), false);
  const parsed = readCloudSessionCookie(`other=x; ${CLOUD_SESSION_COOKIE}=${issued.token}`);
  assert.equal(parsed, issued.token);
  assert.equal(readCloudSessionCookie(`${CLOUD_SESSION_COOKIE}=${issued.token}; ${CLOUD_SESSION_COOKIE}=${issued.token}`), null);
  assert.equal(readCloudSessionCookie(`${CLOUD_SESSION_COOKIE}=bad`), null);
  assert.match(cloudSessionCookie(issued.token), /; Path=\/; Secure; HttpOnly; SameSite=Lax/);
  assert.match(cloudSessionCookie(null), /Max-Age=0/);
  const session = await sessions.resolve(parsed);
  assert.equal(session.accountId, account);
  assert.equal(sessions.canMutate(session, session.csrfToken), true);
  assert.equal(sessions.canMutate(session, issued.token), false);
  const another = await sessions.issue(account, now);
  assert.equal(sessions.canMutate(session, (await sessions.resolve(another.token)).csrfToken), false);
  assert.equal(sessions.isRecent(session), true);
  time += 600001;
  assert.equal(sessions.isRecent(session), false);
  await sessions.revoke(session);
  assert.equal(await sessions.resolve(parsed), null);
  time = another.expiresAt;
  assert.equal(await sessions.resolve(another.token), null);
  await assert.rejects(() => sessions.issue(account, time + 1));
});
