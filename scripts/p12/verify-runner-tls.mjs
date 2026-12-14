import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, unlinkSync, rmdirSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

export async function verifyRunnerTls({container, port, password, sql, docker, required}) {
  const dir = mkdtempSync(join(tmpdir(), 'sigil-p12-db-tls-'));
  const cert = join(dir, 'runner.pem');
  const key = join(dir, 'runner.key');
  const gitOpenSsl = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', 'openssl.exe');
  const openssl = process.platform === 'win32' && existsSync(gitOpenSsl) ? gitOpenSsl : 'openssl';
  try {
    required(spawnSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert],
    {encoding: 'utf8', timeout: 10000, windowsHide: true}), 'generate ephemeral PostgreSQL TLS fixture');
    for (const [from, to] of [[cert, 'crt'], [key, 'key']]) {
      required(docker(['cp', from, `${container}:/tmp/sigil-p12-server.${to}`]), 'install ephemeral TLS fixture');
    }
    required(docker(['exec', '--user', 'root', container, 'chown', 'postgres:postgres', '/tmp/sigil-p12-server.crt', '/tmp/sigil-p12-server.key']), 'isolate TLS files');
    required(docker(['exec', '--user', 'root', container, 'chmod', '0600', '/tmp/sigil-p12-server.key']), 'restrict TLS private key');
    sql("ALTER SYSTEM SET ssl_cert_file='/tmp/sigil-p12-server.crt';\nALTER SYSTEM SET ssl_key_file='/tmp/sigil-p12-server.key';\nALTER SYSTEM SET ssl='on';\nSELECT pg_reload_conf();", 'enable container-only PostgreSQL TLS');
    for (let attempt = 0; attempt < 20; attempt++) {
      if (sql('SHOW ssl', 'wait for PostgreSQL TLS reload') === 'on') break;
      await delay(100);
    }
    assert.equal(sql('SHOW ssl', 'verify enabled fixture TLS'), 'on');
    sql('CREATE DATABASE sigil_p12_staging TEMPLATE sigil_p11_staging', 'create real paused CLI fixture');
    const env = {...process.env, SIGIL_P12_MODE: 'approved-isolated-staging',
      SIGIL_P12_RPC_ORIGIN: 'https://127.0.0.1:1', SIGIL_P12_RPC_ENDPOINT: 'https://127.0.0.1:1/paused-fixture'};
    delete env.NODE_OPTIONS;
    delete env.NODE_EXTRA_CA_CERTS;
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    const script = fileURLToPath(new URL('../run-p12-staging.mjs', import.meta.url));
    const run = (authority, trust = {}) => spawnSync(process.execPath, [script, '--once'], {
      env: {...env, ...trust, SIGIL_P12_DATABASE_URL: `postgresql://sigil_cloud_worker:${password}@${authority}:${port}/sigil_p12_staging?sslmode=verify-full`},
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    for (const [reason, refused] of [['untrusted certificate', run('localhost')],
      ['wrong host on trusted certificate', run('127.0.0.1', {NODE_EXTRA_CA_CERTS: cert})]]) {
      assert.equal(refused.error, undefined);
      assert.equal(refused.status, 1, reason);
      assert.equal(JSON.parse(refused.stderr).kind, 'p12_staging_invocation_refused_or_failed');
      assert.ok(!(refused.stderr + refused.stdout).includes(password));
    }
    const good = run('localhost', {NODE_EXTRA_CA_CERTS: cert});
    assert.equal(good.error, undefined);
    assert.equal(good.status, 0, good.stderr);
    const report = JSON.parse(good.stdout);
    assert.equal(report.kind, 'p12_staging_pass_returned');
    assert.equal(report.postRun.cadenceEnabled, false);
    assert.ok(Object.values(report.counts).every(value => value === 0));
    assert.ok(!(good.stderr + good.stdout).includes(password));
    console.log('P12 worker CLI TLS: actual PostgreSQL accepted matching trusted TLS, refused untrusted and wrong-host certificates, and performed no paused work.');
  } finally {
    for (const file of [cert, key]) if (existsSync(file)) unlinkSync(file);
    rmdirSync(dir);
  }
}
