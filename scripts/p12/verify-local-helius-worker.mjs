import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {fixturePool, load} from '../p11/verify-watch-store.mjs';
import {control} from './phantom-fixture/control.mjs';

const helius = 'https://devnet.helius-rpc.com';
const secondDelegate = 'BmeC4b9itDNgMZvrkQkEem6igWbVpvF9EsgHKZe6LuXs';
export function validateEndpoint(input) {
  try {
    const url = new URL(input);
    if (url.origin !== helius || url.pathname !== '/' || !url.searchParams.get('api-key') ||
        [...url.searchParams].length !== 1 || url.username || url.password || url.hash) throw new Error();
    return url.href;
  } catch {throw new Error('Set the Helius Devnet endpoint through the masked local prompt.');}
}

function fixtureReply(_url, init) {
  const {id, method, params} = JSON.parse(init.body);
  if (method === 'getGenesisHash') {
    return Response.json({jsonrpc: '2.0', id, result: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'});
  }
  assert.equal(method, 'getTokenAccountsByOwner');
  assert.equal(params[0], control.wallet);
  const {getAddressEncoder} = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url))('@solana/kit');
  const addresses = getAddressEncoder();
  const bytes = Buffer.alloc(165);
  bytes.set(addresses.encode(control.mint), 0);
  bytes.set(addresses.encode(control.wallet), 32);
  bytes.writeBigUInt64LE(10n, 64);
  bytes.writeUInt32LE(1, 72);
  bytes.set(addresses.encode(secondDelegate), 76);
  bytes[108] = 1;
  bytes.writeBigUInt64LE(1n, 121);
  const program = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  return Response.json({jsonrpc: '2.0', id, result: {context: {slot: 500}, value: params[1].programId === program ? [
    {pubkey: control.ata, account: {owner: program, executable: false, data: [bytes.toString('base64'), 'base64']}},
  ] : []}});
}

export async function verifyLocalHeliusWorker(port, workerPassword, appPassword, sql, mocked) {
  const origin = mocked ? 'https://p12-fixture.example.test' : helius;
  const endpoint = mocked ? origin + '/rpc' : validateEndpoint(process.env.SIGIL_P12_RPC_ENDPOINT);
  const accounts = [randomUUID(), randomUUID()];
  const app = fixturePool(port, appPassword, 'sigil_cloud_app');
  const worker = fixturePool(port, workerPassword, 'sigil_cloud_worker');
  const {createCloudWatchStore, createMonitoringStatus, createMonitoringHistory, createStagingMonitorPass, createDevnetPilotTransport} =
    load('watch-store', '../jobs/monitoring-status', '../jobs/monitoring-history', '../jobs/staging-monitor-pass', '../jobs/devnet-pilot-transport');
  const store = createCloudWatchStore(() => app.connect());
  const status = createMonitoringStatus(() => app.connect(), 'synthetic_pilot');
  const history = createMonitoringHistory(() => app.connect());
  let requests = 0;
  const transport = createDevnetPilotTransport({origin, endpoint}, async (url, init) => {
    if (requests >= 3) throw new Error('Local test request cap reached');
    requests++;
    return mocked ? fixtureReply(url, init) : fetch(url, init);
  });
  try {
    assert.equal(sql('SELECT count(*) FROM sigil_cloud.delegate_threat_revisions', 'verify no incident rules enrolled'), '0');
    sql(`INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES
      ('${accounts[0]}','https://p12-local-test.example.invalid','owner'),
      ('${accounts[1]}','https://p12-local-test.example.invalid','other')`, 'prepare two isolated tenants');
    const [watch] = await store.importSelected(accounts[0], {consent: {affirmed: true, version: store.consentVersion},
      watches: [{chain: 'solana:devnet', address: control.wallet, label: 'Authorized Devnet control'}]});
    assert.match(watch.id, /^[0-9a-f-]{36}$/);
    sql(`INSERT INTO sigil_cloud.staging_monitor_cohort(position,watch_id) VALUES (1,'${watch.id}');
      UPDATE sigil_cloud.provider_budgets SET enabled=true,unit_cap=3,dispatch_interval_ms=250;
      UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true`, 'enable only the disposable control');
    const run = createStagingMonitorPass(() => worker.connect(), transport);
    const result = await run();
    assert.ok(result.queued === 1 && result.stored === 1 && requests === 3, 'Worker did not store a comparable three-read scan');
    assert.equal(sql('SELECT units FROM sigil_cloud.provider_budgets', 'verify scan admission'), '3');
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.wallet_delegate_edges WHERE watch_id='${watch.id}'
      AND delegate='${secondDelegate}'`, 'verify retained active control'), '1');
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.wallet_delegate_edges WHERE watch_id='${watch.id}'
      AND delegate='${control.delegate}'`, 'verify revoked delegate absent from fresh projection'), '0');
    const own = await status(accounts[0]);
    assert.equal(own.watches.length, 1);
    assert.equal(own.watches[0].state, 'current');
    assert.ok(own.watches[0].lastSuccessAt);
    const current = await history(accounts[0], watch.id);
    assert.ok(current.snapshot.fresh);
    assert.deepEqual(current.current, []);
    assert.equal(await history(accounts[1], watch.id), null);
    assert.deepEqual((await status(accounts[1])).watches, []);
    assert.equal((await run()).stored, 0);
    assert.equal(requests, 3);
    assert.equal(await store.remove(accounts[0], watch.id), true);
    assert.equal(await history(accounts[0], watch.id), null);
    assert.equal(sql('SELECT count(*) FROM sigil_cloud.wallet_snapshots', 'verify removal of the test snapshot'), '0');
    console.log(JSON.stringify({kind: 'p12_local_worker_control', transport: mocked ? 'simulated' : 'helius_devnet',
      requests, storedSnapshots: 1, watchStatus: 'current', activeControlObserved: true, revokedControlAbsent: true,
      tenantIsolation: true, duplicateRunDispatched: false, optOutCleaned: true, incidentRuleChecked: false}));
  } finally {
    try {sql('UPDATE sigil_cloud.staging_monitor_cadence SET enabled=false; UPDATE sigil_cloud.provider_budgets SET enabled=false;',
      'pause the disposable control');} finally {await Promise.all([worker.end(), app.end()]);}
  }
}
