import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const erased = '31000000-0000-4000-8000-000000000001';
const kept = '31000000-0000-4000-8000-000000000002';
const removed = '32000000-0000-4000-8000-000000000002';
const other = '32000000-0000-4000-8000-000000000003';
const target = 'sigil_p11_restored';
const archive = '/tmp/sigil-p11-synthetic.dump';
const hash = input => createHash('sha256').update(input).digest('hex');
const replay = readFileSync(new URL('./restore-replay.sql', import.meta.url), 'utf8');

export function verifyBackupRestore(exec, sourceSql, extension) {
  sourceSql(`
    INSERT INTO sigil_cloud.accounts (id, oidc_issuer, oidc_subject, watch_order) VALUES
      ('${erased}', 'https://backup.example.test', 'to-erase', 'label'),
      ('${kept}', 'https://backup.example.test', 'to-keep', 'label');
    INSERT INTO sigil_cloud.watches (id, account_id, chain, address, label, consent_version) VALUES
      ('32000000-0000-4000-8000-000000000001', '${erased}', 'eip155:1', '0x' || repeat('a',40), 'Synthetic erased', 'cloud-watch-v1'),
      ('${removed}', '${kept}', 'eip155:1', '0x' || repeat('a',40), 'Synthetic opted-out', 'cloud-watch-v1'),
      ('${other}', '${kept}', 'eip155:1', '0x' || repeat('b',40), 'Synthetic retained', 'cloud-watch-v1');
    INSERT INTO sigil_cloud.sessions (digest, account_id, authenticated_at, issued_at, expires_at) VALUES
      (repeat('x',43), '${erased}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '8 hours'),
      (repeat('y',43), '${kept}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '8 hours');
    INSERT INTO sigil_cloud.oidc_attempts VALUES (repeat('z',43), repeat('a',43), repeat('b',43), repeat('c',43), CURRENT_TIMESTAMP + INTERVAL '5 minutes');
  `, 'seed synthetic data before backup');
  extension?.seed(sourceSql);
  exec(['pg_dump', '-U', 'postgres', '-d', 'sigil_p11_staging', '--format=custom', '--file=' + archive],
    'capture native PostgreSQL backup');

  // The source changes after the backup is sealed. Export recovery markers separately.
  sourceSql(`
    BEGIN;
    DELETE FROM sigil_cloud.accounts WHERE id = '${erased}';
    INSERT INTO sigil_cloud.account_erasures (account_id) VALUES ('${erased}');
    DELETE FROM sigil_cloud.watches WHERE id = '${removed}' AND account_id = '${kept}';
    INSERT INTO sigil_cloud.watch_removals (watch_id, account_id) VALUES ('${removed}', '${kept}');
    COMMIT;
  `, 'record synthetic post-backup deletion and opt-out');
  const raw = sourceSql(`
    SELECT jsonb_build_object('version', 1,
      'accounts', (SELECT jsonb_agg(a ORDER BY account_id) FROM sigil_cloud.account_erasures a WHERE account_id = '${erased}'),
      'watches', (SELECT jsonb_agg(w ORDER BY watch_id) FROM sigil_cloud.watch_removals w WHERE watch_id = '${removed}'));
  `, 'capture separate synthetic recovery manifest');
  const manifest = JSON.parse(raw);
  const digest = hash(raw);
  assert.equal(manifest.accounts.length, 1);
  assert.equal(manifest.watches.length, 1);

  const sql = (statement, stage) => exec(['psql', '-X', '-Aqt', '-U', 'postgres', '-d', target, '-v', 'ON_ERROR_STOP=1'], stage, statement);
  exec(['createdb', '-U', 'postgres', target], 'create empty restore target');
  sql(`REVOKE CONNECT ON DATABASE ${target} FROM PUBLIC;`, 'close restore target to tenant, session and identity roles');
  exec(['pg_restore', '--single-transaction', '--exit-on-error', '-U', 'postgres', '-d', target, archive], 'restore full synthetic database backup');
  assert.equal(sql(`
    SELECT bool_and(NOT has_database_privilege(role_name, current_database(), 'CONNECT'))
    FROM unnest(ARRAY['sigil_cloud_app','sigil_cloud_session','sigil_cloud_identity','sigil_cloud_erase','sigil_cloud_cleanup']) AS role_name;
  `, 'verify restored database is still closed'), 't');
  const counts = () => JSON.parse(sql(`
    SELECT jsonb_build_array(
      (SELECT count(*) FROM sigil_cloud.accounts WHERE id = '${erased}'),
      (SELECT count(*) FROM sigil_cloud.watches WHERE account_id = '${erased}' OR id = '${removed}'),
      (SELECT count(*) FROM sigil_cloud.sessions),
      (SELECT count(*) FROM sigil_cloud.oidc_attempts),
      (SELECT count(*) FROM sigil_cloud.watches WHERE id = '${other}'),
      (SELECT count(*) FROM sigil_cloud.accounts WHERE id = '${kept}' AND watch_order = 'label'));
  `, 'check restored fixture state'));
  const unsafe = [1, 2, 2, 1, 1, 1];
  assert.deepEqual(counts(), unsafe, 'offline backup must contain the data that needs removal');
  const apply = candidate => {
    assert.equal(hash(candidate), digest, 'recovery manifest does not match the independently captured staging digest');
    const serialized = Buffer.from(candidate).toString('base64');
    assert.match(serialized, /^[A-Za-z0-9+/]+={0,2}$/);
    const statement = replay.replace('__P11_MANIFEST_BASE64__', serialized)
      .replace('-- P11_RECOVERY_EXTENSION', () => extension?.resetSql ?? '');
    sql(statement, 'replay recovery manifest with access closed');
  };
  assert.throws(() => apply(JSON.stringify({...manifest, watches: []})), /independently captured/);
  assert.deepEqual(counts(), unsafe);
  sql(`GRANT CONNECT ON DATABASE ${target} TO sigil_cloud_app;`, 'exercise restore access guard without starting the app');
  assert.throws(() => apply(raw), /closed isolated restore target/);
  assert.deepEqual(counts(), unsafe);
  sql(`REVOKE CONNECT ON DATABASE ${target} FROM sigil_cloud_app;`, 'restore closed access before recovery');
  sql(`ALTER TABLE sigil_cloud.watch_removals ADD CONSTRAINT test_manifest_failure CHECK (watch_id <> '${removed}')`,
    'inject controlled recovery marker failure');
  assert.throws(() => apply(raw), /test_manifest_failure/);
  assert.deepEqual(counts(), unsafe, 'failed replay must not partially modify the restored database');
  extension?.verifyBeforeReplay(sql, () => apply(raw));
  sql('ALTER TABLE sigil_cloud.watch_removals DROP CONSTRAINT test_manifest_failure', 'remove controlled recovery marker failure');
  apply(raw);
  apply(raw);
  assert.deepEqual(counts(), [0, 0, 0, 0, 1, 1]);
  extension?.verifyAfterReplay(sql);
  assert.equal(sql(`
    BEGIN;
    SET LOCAL ROLE sigil_cloud_app;
    SET LOCAL sigil_cloud.account_id = '${kept}';
    SELECT string_agg(label, ',') FROM sigil_cloud.watches WHERE account_id = '${kept}';
    ROLLBACK;
  `, 'verify restored tenant row policies preserve only its retained watch'), 'Synthetic retained');
  assert.equal(sql(`
    SELECT jsonb_build_object('version', 1,
      'accounts', (SELECT jsonb_agg(a) FROM sigil_cloud.account_erasures a WHERE account_id = '${erased}'),
      'watches', (SELECT jsonb_agg(w) FROM sigil_cloud.watch_removals w WHERE watch_id = '${removed}'));
  `, 'check original marker timestamps survived replay'), raw);
  console.log('P11 native backup/restore: closed fresh target, granted CONNECT and incomplete manifest rejected, atomic replay, restored sessions and attempts invalidated, retained tenant intact.');
}
