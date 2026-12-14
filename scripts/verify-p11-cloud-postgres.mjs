import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { storeTestAccounts, verifyOidcStore, verifySessionStore, verifyWatchHttp, verifyWatchStore } from './p11/verify-watch-store.mjs';

const docker = (args, input) => spawnSync('docker', args, {input, encoding: 'utf8', timeout: 25000, windowsHide: true});
const required = (result, stage) => {
  if (result.error || result.status !== 0) throw new Error(`${stage}: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout.trim();
};
const withKeycloak = process.argv.includes('--keycloak');
const withPilot = process.argv.includes('--pilot');
const withDfxStore = process.argv.includes('--dfx-store');
const withEvmStore = process.argv.includes('--evm-store');
const withEntitlements = process.argv.includes('--entitlements-store');
const withP20 = process.argv.includes('--p20-load');
const withRunnerTls = process.argv.includes('--runner-tls');
const withHelius = process.argv.includes('--helius-local');
const withHeliusFixture = process.argv.includes('--helius-local-fixture');
if (withP20 && process.argv.slice(2).some(arg => arg !== '--p20-load')) {
  throw new Error('P20 needs a dedicated synthetic-only run');
}
if (withHelius && withHeliusFixture) throw new Error('Select either the live Helius test or the offline fixture');
if ((withHelius || withHeliusFixture) && (withPilot || withRunnerTls || process.argv.includes('--jobs') || withKeycloak || withDfxStore || withEvmStore || withEntitlements)) {
  throw new Error('The local Helius worker test must use a dedicated fixture run');
}
const localHelius = withHelius || withHeliusFixture ? await import('./p12/verify-local-helius-worker.mjs') : null;
if (withHelius) localHelius.validateEndpoint(process.env.SIGIL_P12_RPC_ENDPOINT);
const withJobs = process.argv.includes('--jobs') || withPilot || withRunnerTls || withHelius || withHeliusFixture || withDfxStore || withEvmStore || withEntitlements || withP20;
const withStore = process.argv.includes('--store') || withKeycloak || withJobs;
const withInboxRestore = process.argv.includes('--inbox-restore');
const withDfxRestore = process.argv.includes('--dfx-restore');
const withEvmRestore = process.argv.includes('--evm-restore');
if ([withDfxRestore,withEvmRestore,withInboxRestore,process.argv.includes('--monitor-restore')].filter(Boolean).length>1) {
  throw new Error('Use a dedicated monitoring restore run');
}
const withMonitoringRestore = process.argv.includes('--monitor-restore') || withInboxRestore || withDfxRestore || withEvmRestore;
const withRestore = process.argv.includes('--restore') || withMonitoringRestore;
if (withRestore && withStore) throw new Error('P11 backup/restore must run without a published database port or browser');
const image = required(docker(['image', 'inspect', 'postgres:16-alpine', '--format', '{{.Id}}']), 'inspect local image');
if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Expected an immutable local PostgreSQL image ID');
const name = `sigil-p11-${randomUUID()}`;
const password = randomBytes(32).toString('hex');
let started = false;
try {
  required(docker(['run', '--detach', '--rm', '--pull', 'never', '--name', name,
    ...(withStore ? ['-p', '127.0.0.1::5432', '-e', `POSTGRES_PASSWORD=${password}`]
      : ['--network', 'none', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust']),
    '-e', 'POSTGRES_DB=sigil_p11_staging', image]), 'start isolated temporary database');
  started = true;
  let ready = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    const probe = docker(['exec', '-e', `PGPASSWORD=${password}`, name, 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-Atqc', 'SELECT 1']);
    if (probe.status === 0 && probe.stdout.trim() === '1') { ready = true; break; }
    await setTimeout(500);
  }
  if (!ready) throw new Error('Isolated PostgreSQL did not start');
  const exec = (args, stage, input) => required(docker(['exec', '-i', name, ...args], input), stage);
  const sql = (text, stage, database = 'sigil_p11_staging') =>
    exec(['psql', '-X', '-Aqt', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1'], stage, text);
  const applyP12Schema = () => {
    for (const file of ['001-wallet-jobs','002-wallet-snapshots','003-wallet-revisions','004-threat-fanout',
      '005-exposure-projections','006-durable-fanout','007-correlation-worker','008-provider-budget','009-monitoring-status','010-monitoring-retention',
      '011-monitoring-health','012-staging-cadence','013-monitoring-history','014-provider-dispatch-pacing','015-monitoring-export',
      '016-reviewed-delegate-source']) {
      sql(readFileSync(new URL(`./p12/${file}.sql`, import.meta.url), 'utf8'), `apply staged ${file}`);
    }
    sql(readFileSync(new URL('./p12/monitor-retention.test.sql', import.meta.url), 'utf8'), 'verify staged monitoring retention');
    console.log('P12 PostgreSQL retention: bounded batches preserve current views, live leases and recent events.');
  };
  const applyP13Schema = () => {
    for (const file of ['001-private-inbox','002-private-inbox-access','003-inbox-retention','004-inbox-export','005-delivery-rehearsal',
      '006-delivery-rehearsal-health']) {
      sql(readFileSync(new URL(`./p13/${file}.sql`, import.meta.url), 'utf8'), `apply isolated P13 ${file}`);
    }
  };
  const applyP14Schema = () => {
    for (const file of ['001-dfx-staging-storage','002-dfx-staging-archive']) {
      sql(readFileSync(new URL(`./p14/${file}.sql`, import.meta.url), 'utf8'), `apply isolated ${file}`);
    }
  };
  sql(`CREATE ROLE sigil_cloud_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sigil_cloud_session NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sigil_cloud_identity NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sigil_cloud_erase NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sigil_cloud_cleanup NOLOGIN NOSUPERUSER NOBYPASSRLS;`,
    'create restricted test roles');
  const path = new URL('./p11/001-cloud-watches.sql', import.meta.url);
  sql(readFileSync(path, 'utf8'), 'apply staged cloud schema');
  sql(readFileSync(new URL('./p11/002-cloud-sessions.sql', import.meta.url), 'utf8'), 'apply staged session schema');
  sql(readFileSync(new URL('./p11/003-cloud-identity.sql', import.meta.url), 'utf8'), 'apply staged identity schema');
  sql(readFileSync(new URL('./p11/004-cloud-erasure.sql', import.meta.url), 'utf8'), 'apply staged erasure schema');
  const cleanupMigration = new URL('./p11/005-cloud-expiry.sql', import.meta.url);
  const cleanupBatch = new URL('./p11/cloud-expiry-batch.sql', import.meta.url);
  const cleanupTest = readFileSync(new URL('./p11/cloud-expiry.test.sql', import.meta.url), 'utf8');
  sql(readFileSync(cleanupMigration, 'utf8'), 'apply staged expiry policy');
  sql(readFileSync(new URL('./p11/006-cloud-preferences.sql', import.meta.url), 'utf8'), 'apply staged account preferences');
  sql(readFileSync(new URL('./p11/007-cloud-watch-removals.sql', import.meta.url), 'utf8'), 'apply staged watch removal markers');
  const cleanupCounts = sql(cleanupTest.replaceAll('-- RUN CLEANUP BATCH', readFileSync(cleanupBatch, 'utf8')),
    'verify staged expiry cleanup');
  if (cleanupCounts.split(/\r?\n/).join(',') !== '500|500,1|1,0|0') throw new Error('Unexpected expiry cleanup batch counts');
  console.log('P11 PostgreSQL expiry cleanup: exact cutoff, least privilege, bounded batches and repeat run passed.');
  sql(readFileSync(new URL('./p11/cloud-watch-isolation.test.sql', import.meta.url), 'utf8'), 'verify cloud isolation');
  if (withRestore) {
    const {verifyBackupRestore} = await import('./p11/verify-backup-restore.mjs');
    let extension;
    if (withMonitoringRestore) {
      sql(`CREATE ROLE sigil_cloud_worker NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE sigil_cloud_rule_writer NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE sigil_cloud_acquisition NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE sigil_cloud_status_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE sigil_cloud_retention_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;`, 'create isolated offline monitoring roles');
      applyP12Schema();
      extension = (await import('./p12/verify-monitor-restore.mjs')).monitoringRestore;
      if (withInboxRestore) {
        applyP13Schema();
        extension = (await import('./p13/verify-inbox-restore.mjs')).inboxRestore(extension);
      }
      if (withDfxRestore) {
        applyP14Schema();
        extension = (await import('./p14/dfx-restore.mjs')).dfxRestore;
      }
      if (withEvmRestore) {
        sql(readFileSync(new URL('./p15/001-evm-staging-storage.sql', import.meta.url), 'utf8'), 'apply isolated P15 storage');
        extension = (await import('./p15/evm-restore.mjs')).evmRestore;
      }
    }
    verifyBackupRestore((args, stage, input) => required(docker(['exec', '-i', name, ...args], input), stage), sql, extension);
  }
  if (withStore) {
    const loginPassword = randomBytes(32).toString('hex');
    const sessionPassword = randomBytes(32).toString('hex');
    const identityPassword = randomBytes(32).toString('hex');
    const erasePassword = randomBytes(32).toString('hex');
    // Values below are generated or fixed synthetic fixtures, never operator inputs.
    sql(`ALTER ROLE sigil_cloud_app LOGIN PASSWORD '${loginPassword}';
      ALTER ROLE sigil_cloud_session LOGIN PASSWORD '${sessionPassword}';
      ALTER ROLE sigil_cloud_identity LOGIN PASSWORD '${identityPassword}';
      ALTER ROLE sigil_cloud_erase LOGIN PASSWORD '${erasePassword}';
      INSERT INTO sigil_cloud.accounts (id, oidc_issuer, oidc_subject) VALUES
      ('${storeTestAccounts[0]}', 'https://issuer.example.test', 'store-first'),
      ('${storeTestAccounts[1]}', 'https://issuer.example.test', 'store-second');`, 'prepare synthetic runtime principals');
    const binding = required(docker(['port', name, '5432/tcp']), 'inspect loopback publication');
    const match = /^127\.0\.0\.1:(\d+)$/.exec(binding);
    if (!match) throw new Error('Expected one loopback-only port');
    await verifyWatchStore(Number(match[1]), loginPassword);
    await verifySessionStore(Number(match[1]), sessionPassword);
    await verifyOidcStore(Number(match[1]), identityPassword);
    await verifyWatchHttp(Number(match[1]), loginPassword, sessionPassword, erasePassword, sql);
    if (withJobs) {
      const {verifyJobs} = await import('./p12/verify-jobs.mjs');
      const workerPassword = randomBytes(32).toString('hex');
      const rulePassword = randomBytes(32).toString('hex');
      sql(`CREATE ROLE sigil_cloud_worker LOGIN PASSWORD '${workerPassword}' NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE sigil_cloud_rule_writer LOGIN PASSWORD '${rulePassword}' NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE sigil_cloud_acquisition NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE sigil_cloud_status_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE sigil_cloud_retention_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;`, 'create isolated worker principals');
      applyP12Schema();
      if (withEvmStore) {
        sql(readFileSync(new URL('./p15/001-evm-staging-storage.sql', import.meta.url), 'utf8'), 'apply isolated P15 storage');
        sql(readFileSync(new URL('./p15/002-evm-watch-read.sql', import.meta.url), 'utf8'), 'apply local P15 read projection');
        const {verifyEvmStore} = await import('./p15/verify-evm-store.mjs');
        await verifyEvmStore(Number(match[1]), workerPassword, loginPassword, sessionPassword, erasePassword, sql);
      }
      if (withDfxStore) {
        applyP14Schema();
        sql(readFileSync(new URL('./p14/dfx-storage.test.sql', import.meta.url), 'utf8'), 'verify isolated P14 storage');
        sql(readFileSync(new URL('./p14/dfx-archive.test.sql', import.meta.url), 'utf8'), 'verify isolated P14 archive and retention');
        console.log('P14 PostgreSQL storage: tenant scope, pinned monotonic slots, atomic rollback, bounded evidence and opt-out passed.');
        const {verifyDfxHttp} = await import('./p14/verify-dfx-http.mjs');
        await verifyDfxHttp(Number(match[1]), loginPassword, sessionPassword, sql);
      }
      if (!localHelius && !withP20) {
        applyP13Schema();
        sql(readFileSync(new URL('./p13/delivery-rehearsal.test.sql', import.meta.url), 'utf8'), 'verify P13 synthetic delivery rehearsal');
        console.log('P13 synthetic delivery rehearsal: fenced attempts, retry due time, unknown outcomes, bounded queued cancellation, opt-out and erasure passed.');
        const {verifyDeliveryRace} = await import('./p13/verify-delivery-race.mjs');
        await verifyDeliveryRace(Number(match[1]), loginPassword, sessionPassword, sql);
        await verifyJobs(Number(match[1]), workerPassword, loginPassword, erasePassword, rulePassword, sql);
      }
      if (withPilot) {
        const {verifyPilot} = await import('./p12/verify-pilot.mjs');
        const operatorPassword = randomBytes(32).toString('hex');
        sql(`CREATE ROLE sigil_test_p12_operator LOGIN PASSWORD '${operatorPassword}' NOSUPERUSER NOBYPASSRLS;
          GRANT USAGE ON SCHEMA sigil_cloud TO sigil_test_p12_operator;
          GRANT SELECT (profile), UPDATE (enabled) ON sigil_cloud.staging_monitor_cadence, sigil_cloud.provider_budgets TO sigil_test_p12_operator;`,
        'create isolated pause test principal');
        await verifyPilot(Number(match[1]), workerPassword, loginPassword, rulePassword, operatorPassword, sql);
      }
      if (withRunnerTls) {
        const {verifyRunnerTls} = await import('./p12/verify-runner-tls.mjs');
        await verifyRunnerTls({container: name, port: Number(match[1]), password: workerPassword, sql, docker, required});
      }
      if (localHelius) {
        await localHelius.verifyLocalHeliusWorker(Number(match[1]), workerPassword, loginPassword, sql, withHeliusFixture);
      }
      if (withEntitlements) {
        for (const file of ['001-local-entitlements','002-local-scan-quota']) {
          sql(readFileSync(new URL(`./p18/${file}.sql`, import.meta.url), 'utf8'), `apply isolated ${file}`);
        }
        const {verifyEntitlements} = await import('./p18/verify-entitlements.mjs');
        await verifyEntitlements(Number(match[1]), workerPassword, loginPassword, sessionPassword, sql);
      }
      if (withP20) {
        const {verifyLoad} = await import('./p20/verify-load.mjs');
        await verifyLoad({port: Number(match[1]), workerPassword, loginPassword, erasePassword, rulePassword, sql, exec});
      }
    }
    if (withKeycloak) {
      const {verifyKeycloakBrowser} = await import('./p11/verify-keycloak-browser.mjs');
      await verifyKeycloakBrowser(Number(match[1]), {
        sigil_cloud_app: loginPassword, sigil_cloud_session: sessionPassword,
        sigil_cloud_identity: identityPassword, sigil_cloud_erase: erasePassword,
      });
    }
  }
  console.log(`P11 PostgreSQL isolation passed for ${image}. ${withStore ? 'Loopback-only' : 'No network'}; no production database was used.`);
} finally {
  if (started) required(docker(['stop', '--time', '5', name]), 'remove owned temporary database');
}
