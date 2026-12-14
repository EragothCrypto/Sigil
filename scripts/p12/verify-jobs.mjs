import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {generateKeyPairSync, sign} from 'node:crypto';
import { fixturePool, load, storeTestAccounts } from '../p11/verify-watch-store.mjs';

export async function verifyJobs(port, workerPassword, appPassword, erasurePassword, rulePassword, sql) {
  const worker = fixturePool(port, workerPassword, 'sigil_cloud_worker');
  const app = fixturePool(port, appPassword, 'sigil_cloud_app');
  const erase = fixturePool(port, erasurePassword, 'sigil_cloud_erase');
  const rules = fixturePool(port, rulePassword, 'sigil_cloud_rule_writer');
  const account = storeTestAccounts[1];
  try {
    const {createWalletJobQueue, createSolanaWalletWorker, createThreatFanout, createDelegateCorrelator, createDurableThreatDispatch,
      createProviderBudget, createBudgetedSolanaReader, createMonitoringStatus, createMonitoringHistory, recordWorkerTick, createCloudWatchStore, createCloudAccountEraser, createInboxMaterializer} =
      load('../jobs/wallet-queue', '../jobs/solana-worker', '../jobs/threat-fanout', '../jobs/delegate-correlator', '../jobs/durable-threat-dispatch',
        '../jobs/provider-budget', '../jobs/monitoring-status', '../jobs/monitoring-history', 'watch-store', 'account-erasure', '../alerts/inbox-materializer');
    const queue = createWalletJobQueue((statement, params) => worker.query(statement, params));
    const store = createCloudWatchStore(() => app.connect());
    const eraseAccount = createCloudAccountEraser(() => erase.connect());
    const entries = [1, 2, 3, 4].map(n => ({chain: 'eip155:1', label: 'Synthetic queue ' + n,
      address: '0x' + n.toString(16).repeat(40)}));
    const watches = await store.importSelected(account, {consent: {affirmed: true, version: store.consentVersion}, watches: entries});
    const ids = entries.map(entry => watches.find(watch => watch.address === entry.address).id);
    await assert.rejects(() => worker.query('SELECT address FROM sigil_cloud.watches'), {code: '42501'});
    await assert.rejects(() => app.query('SELECT watch_id FROM sigil_cloud.wallet_jobs'), {code: '42501'});
    assert.equal(await queue.enqueue('ffffffff-0000-4000-8000-000000000004'), false);
    for (const id of ids) assert.equal(await queue.enqueue(id), true);
    assert.equal(await queue.enqueue(ids[0]), false);
    await assert.rejects(() => queue.claim(21), /invalid_wallet_batch/);
    await assert.rejects(() => queue.reapExhausted(0), /invalid_wallet_batch/);
    const lock = await worker.connect();
    let one;
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT watch_id FROM sigil_cloud.wallet_jobs WHERE watch_id = $1 FOR UPDATE', [ids[0]]);
      const result = await queue.claim(1);
      [one] = result;
      assert.ok(one && one.watchId !== ids[0], 'the claim must skip a row genuinely locked by another connection');
    } finally {
      try {await lock.query('ROLLBACK');} finally {lock.release();}
    }
    const [firstBatch, secondBatch] = await Promise.all([queue.claim(1), queue.claim(2)]);
    const two = [...firstBatch, ...secondBatch];
    const batch = [one, ...two];
    assert.equal(batch.length, 4);
    assert.equal(new Set(batch.map(lease => lease.watchId)).size, 4);
    assert.deepEqual(await queue.claim(1), []);
    const watchId = one.watchId;
    const expire = id => sql(`UPDATE sigil_cloud.wallet_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE watch_id = '${id}'`,
      'simulate elapsed worker lease on isolated job');
    expire(watchId);
    assert.equal(await queue.complete(one), false, 'an expired lease cannot commit before another worker claims it');
    const [replacement] = await queue.claim(1);
    assert.equal(replacement.watchId, watchId);
    assert.equal(BigInt(replacement.fence), BigInt(one.fence) + 1n);
    assert.equal(await queue.complete(one), false, 'stale fence cannot complete a renewed lease');
    assert.equal(await queue.fail(one, 'worker_failed'), false, 'stale fence cannot alter retry state');
    assert.equal(await queue.fail(replacement, 'provider_unavailable'), true);
    assert.deepEqual(await queue.claim(1), [], 'backoff keeps retry out of the claim batch');
    sql(`UPDATE sigil_cloud.wallet_jobs SET due_at = clock_timestamp() - interval '1 second' WHERE watch_id = '${watchId}'`,
      'advance synthetic backoff');
    const [last] = await queue.claim(1);
    assert.equal(last.attempt, 3);
    expire(last.watchId);
    assert.equal(await queue.reapExhausted(1), 1);
    assert.equal(await queue.reapExhausted(1), 0);
    assert.equal(sql(`SELECT state FROM sigil_cloud.wallet_jobs WHERE watch_id = '${watchId}'`, 'read terminal state'), 'dead');
    assert.equal(await queue.complete(last), false);
    const [removing, completing, erasing] = two;
    assert.equal(await store.remove(account, removing.watchId), true);
    assert.equal(await queue.complete(removing), false);
    assert.equal(await queue.enqueue(removing.watchId), false);
    assert.equal(await queue.complete(completing), true);
    assert.equal(await queue.complete(completing), false);
    const input = {chain: 'solana:devnet', address: '11111111111111111111111111111111', label: 'Synthetic Solana watch'};
    const enroll = async () => (await store.importSelected(account, {consent: {affirmed: true, version: store.consentVersion}, watches: [input]}))
      .find(watch => watch.address === input.address);
    const snapshotCount = () => sql('SELECT count(*) FROM sigil_cloud.wallet_snapshots', 'inspect synthetic snapshot count');
    let reads = 0;
    let mode = 'complete';
    let slot = 120;
    let delegates = [];
    let solana = await enroll();
    const scan = createSolanaWalletWorker(queue, async target => {
      reads++;
      assert.deepEqual(target, {wallet: input.address, cluster: 'devnet'});
      if (mode === 'remove') assert.equal(await store.remove(account, solana.id), true);
      return {legacy: {slot, accounts: delegates}, token2022: mode === 'partial' ? {reason: 'synthetic_failure'} : {slot: slot + 1, accounts: []}};
    });
    await assert.rejects(() => worker.query('SELECT chain, address FROM sigil_cloud.watches'), {code: '42501'});
    await assert.rejects(() => app.query('SELECT evidence FROM sigil_cloud.wallet_snapshots'), {code: '42501'});
    await assert.rejects(() => app.query('SELECT * FROM sigil_cloud.authorized_solana_watch($1,$2)', [solana.id, 1]), {code: '42501'});
    assert.equal(await scan(erasing), 'skipped');
    assert.equal(reads, 0, 'unsupported context must not dispatch acquisition');
    await queue.enqueue(solana.id);
    const [scanLease] = await queue.claim(1);
    assert.equal(await scan({...scanLease, fence: '999'}), 'skipped');
    assert.equal(reads, 0, 'stale lease must not retrieve address or dispatch');
    mode = 'partial';
    assert.equal(await scan(scanLease), 'retry');
    assert.equal(snapshotCount(), '0');
    sql(`UPDATE sigil_cloud.wallet_jobs SET due_at = clock_timestamp() WHERE watch_id = '${solana.id}'`, 'advance synthetic scan retry');
    const [freshLease] = await queue.claim(1);
    mode = 'complete';
    sql('ALTER TABLE sigil_cloud.wallet_snapshots ADD CONSTRAINT synthetic_snapshot_failure CHECK (legacy_slot <> 120)', 'force snapshot failure');
    await assert.rejects(() => scan(freshLease), {constraint: 'synthetic_snapshot_failure'});
    assert.equal(sql(`SELECT state FROM sigil_cloud.wallet_jobs WHERE watch_id = '${solana.id}'`, 'verify failed persistence rolled back acknowledgement'), 'leased');
    sql('ALTER TABLE sigil_cloud.wallet_snapshots DROP CONSTRAINT synthetic_snapshot_failure', 'allow snapshot publication');
    assert.equal(await scan(freshLease), 'stored');
    const status = createMonitoringStatus(() => app.connect(), 'synthetic_pilot');
    const ownStatus = async () => (await status(account)).watches.find(item => item.watchId === solana.id);
    const health = async () => (await status(account)).health;
    assert.equal((await ownStatus()).state, 'paused');
    assert.equal((await health()).worker, 'paused');
    const otherStatus = await status('aaaaaaaa-0000-4000-8000-000000000001');
    assert.deepEqual(otherStatus.watches, []);
    assert.deepEqual(Object.keys(await ownStatus()).sort(), ['lastSuccessAt','nextDueAt','state','watchId']);
    assert.equal((await createMonitoringStatus(() => app.connect(), 'paused')(account)).mode, 'paused');
    sql('UPDATE sigil_cloud.provider_budgets SET enabled=true', 'exercise synthetic monitoring display');
    assert.equal((await health()).worker, 'not_seen');
    await recordWorkerTick((statement, values) => worker.query(statement, values));
    assert.equal((await health()).worker, 'recent_tick');
    sql("UPDATE sigil_cloud.monitor_worker_health SET tick_at=clock_timestamp()-interval '3 minutes'", 'age staged worker tick');
    assert.equal((await health()).worker, 'stale');
    assert.equal((await ownStatus()).state, 'current');
    sql(`UPDATE sigil_cloud.wallet_snapshots SET captured_at=clock_timestamp()-interval '3 minutes' WHERE watch_id='${solana.id}'`, 'age staged snapshot');
    assert.equal((await ownStatus()).state, 'stale');
    sql(`UPDATE sigil_cloud.wallet_jobs SET last_error='incomplete_snapshot' WHERE watch_id='${solana.id}'`, 'inject display-only degraded condition');
    assert.equal((await ownStatus()).state, 'degraded');
    sql('UPDATE sigil_cloud.provider_budgets SET enabled=false', 'return staged provider to paused');
    assert.equal(sql(`SELECT state FROM sigil_cloud.wallet_jobs WHERE watch_id = '${solana.id}'`, 'verify stored evidence also acknowledges the lease'), 'done');
    assert.equal(await scan(freshLease), 'skipped');
    assert.equal(snapshotCount(), '1');
    const eventCount = () => sql('SELECT count(*) FROM sigil_cloud.delegate_change_outbox', 'inspect synthetic outbox count');
    const revisionCount = () => sql('SELECT count(*) FROM sigil_cloud.wallet_snapshot_revisions', 'inspect synthetic revisions');
    assert.equal(revisionCount(), '1');
    assert.equal(eventCount(), '0', 'first observation is not a change event');
    const scheduled = await Promise.all([queue.schedule(solana.id, '1'), queue.schedule(solana.id, '1')]);
    assert.equal(scheduled.filter(Boolean).length, 1);
    const [next] = await queue.claim(1);
    assert.equal(next.attempt, 1);
    assert.ok(BigInt(next.fence) > BigInt(freshLease.fence));
    assert.equal(await queue.schedule(solana.id, '2'), false, 'new generation cannot steal a current lease');
    assert.equal(await scan(next), 'stored', 'an unchanged comparable observation refreshes the latest scan');
    assert.equal(revisionCount(), '1');
    assert.equal(eventCount(), '0');
    assert.equal(await queue.schedule(solana.id, '1'), false, 'finished generation cannot be replayed');
    assert.equal(await queue.schedule(solana.id, '2'), true);
    delegates = [{pubkey: 'So11111111111111111111111111111111111111112',
      account: {owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', executable: false, data: [syntheticDelegateTokenAccount(), 'base64']}}];
    const [changed] = await queue.claim(1);
    assert.equal(await scan(changed), 'skipped', 'conflicting evidence at the same finalized legacy slot must not overwrite');
    assert.equal(eventCount(), '0');
    slot++;
    sql("ALTER TABLE sigil_cloud.delegate_change_outbox ADD CONSTRAINT synthetic_outbox_failure CHECK (event_kind <> 'delegate_inventory_changed')",
      'force outbox failure');
    await assert.rejects(() => scan(changed), {constraint: 'synthetic_outbox_failure'});
    assert.equal(revisionCount(), '1');
    assert.equal(eventCount(), '0');
    assert.equal(sql(`SELECT state FROM sigil_cloud.wallet_jobs WHERE watch_id = '${solana.id}'`, 'verify outbox failure rolls back job completion'), 'leased');
    sql('ALTER TABLE sigil_cloud.delegate_change_outbox DROP CONSTRAINT synthetic_outbox_failure', 'allow outbox event');
    assert.equal(await scan(changed), 'stored');
    assert.equal(await scan(changed), 'skipped');
    assert.equal(revisionCount(), '2');
    assert.equal(eventCount(), '1');
    await assert.rejects(() => app.query('SELECT event_kind FROM sigil_cloud.delegate_change_outbox'), {code: '42501'});
    assert.equal(await queue.schedule(solana.id, '3'), true);
    const [nextBalance] = await queue.claim(1);
    delegates[0].account.data[0] = syntheticDelegateTokenAccount(600n);
    slot--;
    assert.equal(await scan(nextBalance), 'skipped', 'older program slots must not replace the latest observation');
    slot += 2;
    assert.equal(await scan(nextBalance), 'stored');
    assert.equal(revisionCount(), '2', 'a balance-only change is not a delegate inventory revision');
    assert.equal(eventCount(), '1', 'a balance-only change does not produce an outbox event');
    const persisted = JSON.parse(sql(`SELECT evidence FROM sigil_cloud.wallet_snapshots WHERE watch_id = '${solana.id}'`, 'read synthetic delegate for targeting'));
    const observed = persisted.delegates[0].delegate;
    assert.equal(sql(`SELECT delegate FROM sigil_cloud.wallet_delegate_edges WHERE watch_id = '${solana.id}'`, 'observe indexed delegate'), observed);
    const fanout = createThreatFanout(() => rules.connect(), (statement, params) => worker.query(statement, params));
    const correlate = createDelegateCorrelator(() => worker.connect());
    const fence = id => sql(`SELECT fence FROM sigil_cloud.wallet_snapshots WHERE watch_id = '${id}'`, 'read expected synthetic snapshot fence');
    const evaluate = (id, revision, expectedFence = fence(id)) =>
      correlate({watchId: id, id: 'synthetic-rule', cluster: 'devnet', sequence: revision, snapshotFence: expectedFence});
    await assert.rejects(() => worker.query('UPDATE sigil_cloud.delegate_threat_heads SET sequence = 99'), {code: '42501'});
    await assert.rejects(() => rules.query('SELECT * FROM sigil_cloud.wallet_delegate_edges'), {code: '42501'});
    const revision = {id: 'synthetic-rule', cluster: 'devnet', sequence: '1', state: 'confirmed', delegates: [observed]};
    assert.equal(await fanout.accept(revision), true);
    assert.equal(await fanout.accept(revision), false);
    const {privateKey, publicKey} = generateKeyPairSync('ed25519');
    const reviewedFanout = createThreatFanout(() => rules.connect(), (statement, params) => worker.query(statement, params),
      new Map([['synthetic-reviewer', publicKey]]));
    const claim = {schema: 'sigil-reviewed-delegate-v1', id: 'synthetic-reviewed-admission', sequence: '1',
      cluster: 'mainnet-beta', state: 'confirmed', delegates: [observed], reviewedAt: new Date().toISOString(),
      primarySource: 'https://source.example.test/local-fixture', transactions: ['1'.repeat(64)]};
    const envelope = data => {
      const payload = Buffer.from(JSON.stringify(data));
      return {keyId: 'synthetic-reviewer', payload, signature: sign(null, payload, privateKey)};
    };
    await assert.rejects(() => fanout.accept({...revision, cluster: 'mainnet-beta'}), /delegate_review_required/);
    await assert.rejects(() => reviewedFanout.acceptReviewed({...envelope(claim), payload: Buffer.from('{}')}), /delegate_review_signature_refused/);
    await assert.rejects(() => reviewedFanout.acceptReviewed(envelope({...claim, cluster: 'devnet'})), /invalid_delegate_review/);
    assert.equal(await reviewedFanout.acceptReviewed(envelope(claim)), true);
    assert.equal(await reviewedFanout.acceptReviewed(envelope(claim)), false);
    await assert.rejects(() => reviewedFanout.acceptReviewed(envelope({...claim, primarySource: 'https://source.example.test/different'})), /conflicting_delegate_rule_revision/);
    assert.equal(sql("SELECT review->>'keyId' FROM sigil_cloud.delegate_threat_revisions WHERE threat_id='synthetic-reviewed-admission'", 'verify atomic review metadata'), 'synthetic-reviewer');
    await assert.rejects(() => rules.query(`INSERT INTO sigil_cloud.delegate_threat_revisions(cluster,threat_id,sequence,state,old_scope,new_scope)
      VALUES ('mainnet-beta','synthetic-unreviewed',1,'retracted','{}','{}')`), {code: '23514'});
    const [oldTarget] = await fanout.nextPage(revision.id, revision.cluster, '1', null, 1);
    assert.equal(oldTarget, solana.id);
    const inbox = createInboxMaterializer(() => worker.connect());
    const {createInboxStore} = load('../alerts/inbox-store');
    const privateInbox = createInboxStore(() => app.connect());
    assert.equal((await privateInbox.read(account, solana.id)).optedIn, false);
    assert.equal(await privateInbox.setOptIn(storeTestAccounts[0], solana.id, true), false);
    assert.equal(await privateInbox.setOptIn(account, solana.id, true), true);
    await assert.rejects(() => worker.query('UPDATE sigil_cloud.inbox_opt_ins SET opted_in_at=clock_timestamp()'), {code: '42501'});
    const duplicate = await Promise.all([evaluate(solana.id, '1'), evaluate(solana.id, '1')]);
    assert.deepEqual(duplicate.sort(), ['applied','unchanged']);
    const inboxReplay = await Promise.all([inbox(10), inbox(10)]);
    assert.equal(inboxReplay.reduce((total, run) => total + run.recorded, 0), 1);
    assert.equal(sql(`SELECT kind FROM sigil_cloud.inbox_items WHERE watch_id='${solana.id}'`, 'read isolated alert kind'), 'match_observed');
    await assert.rejects(() => app.query('SELECT kind FROM sigil_cloud.inbox_items'), {code: '42501'});
    const itemKey = {cluster: 'devnet', ruleId: 'synthetic-rule', version: '1'};
    assert.equal(await privateInbox.read(storeTestAccounts[0], solana.id), null);
    assert.equal(await privateInbox.ack(storeTestAccounts[0], solana.id, itemKey), false);
    const ownInbox = await privateInbox.read(account, solana.id);
    assert.equal(ownInbox.optedIn, true);
    assert.equal(ownInbox.items[0].state, 'current');
    assert.equal(ownInbox.items[0].acknowledgedAt, null);
    assert.equal(await privateInbox.ack(account, solana.id, itemKey), true);
    const acked = await privateInbox.read(account, solana.id);
    assert.ok(acked.items[0].acknowledgedAt);
    assert.equal(acked.items[0].state, 'current');
    assert.equal(await privateInbox.ack(account, solana.id, itemKey), true);
    assert.equal((await privateInbox.read(account, solana.id)).items[0].acknowledgedAt, acked.items[0].acknowledgedAt);
    sql(`INSERT INTO sigil_cloud.inbox_items(watch_id,cluster,threat_id,version,kind,observed_at)
      SELECT '${solana.id}','devnet','synthetic-expiry',n,'match_observed',clock_timestamp()-interval '31 days'
      FROM generate_series(1,2) n`, 'seed old inbox records');
    const prune = () => sql('BEGIN; SET LOCAL ROLE sigil_cloud_cleanup; SELECT sigil_cloud.prune_private_inbox(1); COMMIT;',
      'exercise cleanup role and bounded inbox retention');
    assert.equal(prune(), '1');
    assert.equal(prune(), '1');
    assert.equal(prune(), '0');
    assert.equal((await privateInbox.read(account, solana.id)).items.length, 1);
    assert.equal((await privateInbox.read(account, solana.id)).optedIn, true);
    await assert.rejects(() => app.query('SELECT sigil_cloud.prune_private_inbox(1)'), {code: '42501'});
    assert.equal(await privateInbox.exportPage(storeTestAccounts[0], solana.id, null), null);
    const archive = await privateInbox.exportPage(account, solana.id, null);
    assert.ok(archive.optedInAt);
    assert.equal(archive.items[0].acknowledgedAt, acked.items[0].acknowledgedAt);
    sql(`INSERT INTO sigil_cloud.inbox_items(watch_id,cluster,threat_id,version,kind,observed_at)
      SELECT '${solana.id}','devnet','synthetic-archive',n,'match_observed',clock_timestamp()
      FROM generate_series(1,21) n`, 'seed inbox export page control');
    const firstInboxPage = await privateInbox.exportPage(account, solana.id, null);
    assert.equal(firstInboxPage.items.length, 20);
    assert.deepEqual(firstInboxPage.nextCursor, {cluster: 'devnet', ruleId: 'synthetic-archive', version: '20'});
    const secondInboxPage = await privateInbox.exportPage(account, solana.id, firstInboxPage.nextCursor);
    assert.deepEqual(secondInboxPage.items.map(item => [item.ruleId,item.version]), [['synthetic-archive','21'],['synthetic-rule','1']]);
    assert.equal(secondInboxPage.nextCursor, null);
    sql("DELETE FROM sigil_cloud.inbox_items WHERE threat_id='synthetic-archive'", 'remove inbox export page control');
    const readHistory = async (tenant, id) => {
      const client = await app.connect();
      try {
        await client.query('BEGIN');
        if (tenant) await client.query("SELECT set_config('sigil_cloud.account_id', $1, true)", [tenant]);
        return (await client.query('SELECT sigil_cloud.own_monitoring_history($1) AS history', [id])).rows[0].history;
      } finally {
        try { await client.query('ROLLBACK'); } finally { client.release(); }
      }
    };
    const recorded = await readHistory(account, solana.id);
    const readArchive = async (tenant, id, section, cursor = []) => {
      const client = await app.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('sigil_cloud.account_id', $1, true)", [tenant]);
        const {rows} = await client.query('SELECT sigil_cloud.own_monitoring_export($1,$2,$3,$4,$5) AS archive',
          [id, section, cursor[0] ?? null, cursor[1] ?? null, cursor[2] ?? null]);
        return rows[0].archive;
      } finally {try {await client.query('ROLLBACK');} finally {client.release();}}
    };
    const snapshotArchive = await readArchive(account, solana.id, 'snapshots');
    assert.ok(snapshotArchive.latest.evidence.delegates.some(item => item.delegate === observed));
    assert.ok(snapshotArchive.items.length >= 1);
    const ruleArchive = await readArchive(account, solana.id, 'correlations');
    assert.equal(ruleArchive.items[0].status, 'matched');
    assert.equal((await readArchive(account, solana.id, 'correlations', ['devnet','synthetic-rule','1'])).items.length, 0);
    assert.equal(await readArchive(storeTestAccounts[0], solana.id, 'snapshots'), null);
    await assert.rejects(() => app.query('SELECT evidence FROM sigil_cloud.wallet_snapshot_revisions'), {code: '42501'});
    sql(`INSERT INTO sigil_cloud.delegate_exposure_versions
      (watch_id,cluster,threat_id,version,revision,snapshot_fence,status,matches)
      SELECT watch_id,cluster,threat_id,n,revision,snapshot_fence+n,status,matches
      FROM sigil_cloud.delegate_exposure_versions CROSS JOIN generate_series(2,7) n WHERE watch_id='${solana.id}' AND version=1`,
    'seed extra synthetic archive rows for cursor test');
    const firstArchivePage = await readArchive(account, solana.id, 'correlations');
    assert.deepEqual(firstArchivePage.items.map(item => item.version), ['1','2','3','4','5']);
    assert.deepEqual(firstArchivePage.nextCursor, {cluster: 'devnet', ruleId: 'synthetic-rule', version: '5'});
    const lastArchivePage = await readArchive(account, solana.id, 'correlations', ['devnet','synthetic-rule','5']);
    assert.deepEqual(lastArchivePage.items.map(item => item.version), ['6','7']);
    assert.equal(lastArchivePage.nextCursor, null);
    sql(`DELETE FROM sigil_cloud.delegate_exposure_versions WHERE watch_id='${solana.id}' AND version>1`, 'remove archive cursor fixtures');
    const apiHistory = createMonitoringHistory(() => app.connect());
    assert.deepEqual(await apiHistory(account, solana.id), recorded);
    assert.equal(await apiHistory(storeTestAccounts[0], solana.id), null);
    assert.equal(await apiHistory(account, 'malformed'), null);
    assert.equal(recorded.current[0].state, 'evaluated');
    assert.equal(recorded.current[0].status, 'matched');
    assert.equal(recorded.history[0].revision, '1');
    assert.equal(typeof recorded.snapshot.legacySlot, 'string');
    assert.equal(JSON.stringify(recorded).includes(observed), false);
    assert.equal(await readHistory(storeTestAccounts[0], solana.id), null);
    assert.equal(await readHistory(account, 'ffffffff-0000-4000-8000-000000000004'), null);
    assert.equal(await readHistory(null, solana.id), null);
    await assert.rejects(() => app.query('SELECT status FROM sigil_cloud.delegate_exposure_versions'), {code: '42501'});
    assert.deepEqual(await fanout.nextPage(revision.id, revision.cluster, '1', oldTarget, 1), []);
    const otherInput = {...input, address: 'So11111111111111111111111111111111111111112'};
    const {getAddressEncoder} = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url))('@solana/kit');
    const otherWatch = (await store.importSelected(account, {consent: {affirmed: true, version: store.consentVersion}, watches: [otherInput]}))
      .find(watch => watch.address === otherInput.address);
    const scanOther = createSolanaWalletWorker(queue, async target => {
      assert.equal(target.wallet, otherInput.address);
      const accountData = syntheticDelegateTokenAccount(500n, 9, getAddressEncoder().encode(otherInput.address));
      return {legacy: {slot: 130, accounts: [{...delegates[0], account: {...delegates[0].account, data: [accountData, 'base64']}}]},
        token2022: {slot: 131, accounts: []}};
    });
    await queue.enqueue(otherWatch.id);
    assert.equal(await scanOther((await queue.claim(1))[0]), 'stored');
    const different = sql(`SELECT delegate FROM sigil_cloud.wallet_delegate_edges WHERE watch_id = '${otherWatch.id}'`, 'read synthetic new-scope edge');
    assert.notEqual(different, observed);
    assert.equal(await fanout.accept({...revision, sequence: '2', delegates: [different]}), true);
    assert.equal((await privateInbox.read(account, solana.id)).items[0].state, 'historical');
    const superseded = await readHistory(account, solana.id);
    assert.equal(superseded.current[0].state, 'needs_recheck');
    assert.equal(superseded.current[0].status, null);
    assert.deepEqual(superseded.history, recorded.history);
    await assert.rejects(() => fanout.accept({...revision, sequence: '2'}), /conflicting_delegate_rule_revision/);
    assert.deepEqual(await fanout.nextPage(revision.id, revision.cluster, '1', null, 5), [], 'superseded revision cannot fan out');
    const expected = [solana.id, otherWatch.id].sort();
    const firstPage = await fanout.nextPage(revision.id, revision.cluster, '2', null, 1);
    assert.deepEqual(firstPage, expected.slice(0, 1));
    assert.deepEqual(await fanout.nextPage(revision.id, revision.cluster, '2', firstPage[0], 1), expected.slice(1),
      'old and new affected scopes are both represented across pages');
    const dispatch = () => createDurableThreatDispatch(() => worker.connect());
    const workCount = () => sql('SELECT count(*) FROM sigil_cloud.delegate_correlation_work', 'inspect durable staged work');
    await assert.rejects(() => rules.query('SELECT * FROM sigil_cloud.delegate_correlation_work'), {code: '42501'});
    const pageArgs = [revision.id, revision.cluster, '2', 1];
    sql('ALTER TABLE sigil_cloud.delegate_fanout_cursors ADD CONSTRAINT test_cursor_failure CHECK (after_watch IS NULL)', 'fail page cursor advancement');
    await assert.rejects(() => dispatch().fanoutPage(...pageArgs), {constraint: 'test_cursor_failure'});
    assert.equal(workCount(), '0', 'page cannot leave queued work after a failed cursor write');
    sql('ALTER TABLE sigil_cloud.delegate_fanout_cursors DROP CONSTRAINT test_cursor_failure', 'allow page cursor advancement');
    const cursorLock = await worker.connect();
    try {
      await cursorLock.query('BEGIN');
      await cursorLock.query(`SELECT sequence FROM sigil_cloud.delegate_fanout_cursors
        WHERE cluster = $1 AND threat_id = $2 AND sequence = $3 FOR UPDATE`, [revision.cluster, revision.id, '2']);
      assert.deepEqual(await dispatch().fanoutPage(...pageArgs), {status: 'skipped', queued: 0});
    } finally {
      try {await cursorLock.query('ROLLBACK');} finally {cursorLock.release();}
    }
    assert.deepEqual(await dispatch().fanoutPage(...pageArgs), {status: 'advanced', queued: 1});
    assert.deepEqual(await dispatch().fanoutPage(...pageArgs), {status: 'advanced', queued: 1}, 'a new worker resumes at persisted cursor');
    assert.deepEqual(await dispatch().fanoutPage(...pageArgs), {status: 'done', queued: 0});
    assert.equal(workCount(), '2');
    assert.deepEqual(await dispatch().fanoutPage(revision.id, revision.cluster, '1', 1), {status: 'skipped', queued: 0});
    const [interrupted] = await dispatch().claim(1);
    assert.equal(interrupted.sequence, '2');
    sql(`UPDATE sigil_cloud.delegate_correlation_work SET lease_until=clock_timestamp()-interval '1 second' WHERE watch_id='${interrupted.watchId}'`,
      'simulate interrupted correlation worker');
    assert.equal(await correlate(interrupted), 'skipped', 'an expired work lease cannot publish');
    const recovered = await dispatch().claim(2);
    assert.equal(recovered.length, 2);
    assert.ok(recovered.some(task => task.watchId === interrupted.watchId && BigInt(task.workFence) > BigInt(interrupted.workFence)));
    assert.equal(await dispatch().settle(interrupted, 'applied'), false);
    assert.equal(await evaluate(solana.id, '1'), 'skipped');
    sql(`UPDATE sigil_cloud.wallet_snapshots SET captured_at = clock_timestamp() - interval '3 minutes' WHERE watch_id = '${solana.id}'`, 'age prior wallet snapshot');
    assert.equal((await readHistory(account, solana.id)).snapshot.fresh, false);
    assert.equal(await evaluate(solana.id, '2'), 'skipped');
    assert.equal(sql(`SELECT status FROM sigil_cloud.delegate_exposure_heads WHERE watch_id = '${solana.id}'`, 'verify stale coverage preserves prior evidence'), 'matched');
    sql(`UPDATE sigil_cloud.wallet_snapshots SET captured_at = clock_timestamp() WHERE watch_id = '${solana.id}'`, 'restore synthetic current snapshot');
    assert.equal(await evaluate(solana.id, '2'), 'applied');
    assert.equal(await evaluate(otherWatch.id, '2'), 'applied');
    sql("ALTER TABLE sigil_cloud.inbox_items ADD CONSTRAINT synthetic_inbox_failure CHECK (kind <> 'attribution_corrected')",
      'force inbox correction failure');
    await assert.rejects(() => inbox(10), {constraint: 'synthetic_inbox_failure'});
    assert.equal(sql(`SELECT kind FROM sigil_cloud.inbox_items WHERE watch_id='${solana.id}' AND replaced_at IS NULL`,
      'failed correction leaves original inbox item intact'), 'match_observed');
    sql('ALTER TABLE sigil_cloud.inbox_items DROP CONSTRAINT synthetic_inbox_failure', 'allow correction replay');
    assert.equal((await inbox(10)).recorded, 1, 'failed insertion did not consume the transition');
    assert.equal(sql(`SELECT kind FROM sigil_cloud.inbox_items WHERE watch_id='${solana.id}' AND replaced_at IS NULL`,
      'latest inbox item is an attribution correction'), 'attribution_corrected');
    assert.equal((await inbox(10)).recorded, 0);
    for (const task of recovered) {
      const replay = await correlate(task);
      assert.equal(replay, 'unchanged', 'after a crash between write and ack the durable work replays without duplicating it');
      assert.equal(await dispatch().settle(task, replay), true);
    }
    const beforeRefresh = fence(solana.id);
    assert.equal(await queue.schedule(solana.id, '4'), true);
    delegates = [];
    slot++;
    assert.equal(await scan((await queue.claim(1))[0]), 'stored');
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.wallet_delegate_edges WHERE watch_id = '${solana.id}'`, 'verify delegate edge removal'), '0');
    sql(`UPDATE sigil_cloud.delegate_snapshot_inbox SET snapshot_fence=snapshot_fence+1,queued_at=clock_timestamp()-interval '1 hour'
      WHERE watch_id='${solana.id}'`, 'model an inbox fence not visible to the reader');
    assert.equal((await dispatch().drainSnapshot(1)).processed, 0, 'cannot consume an inbox row for unseen snapshot evidence');
    sql(`UPDATE sigil_cloud.delegate_snapshot_inbox SET snapshot_fence=snapshot_fence-1 WHERE watch_id='${solana.id}'`, 'restore fixture fence');
    const spawned = await dispatch().drainSnapshot(1);
    assert.equal(spawned.processed, 1, 'snapshot publication durably requests follow-up');
    const secondSpawn = await dispatch().drainSnapshot(1);
    assert.equal(secondSpawn.processed, 1);
    assert.equal((await dispatch().drainSnapshot(1)).processed, 0, 'follow-up is deduplicated');
    assert.deepEqual(await dispatch().consume(2), {settled: 1, failed: 0}, 'new snapshot reopens finished work past the rule cursor');
    assert.equal(sql(`SELECT snapshot_fence FROM sigil_cloud.delegate_exposure_heads WHERE watch_id='${solana.id}'`,
      'verify new snapshot triggered a projection'), fence(solana.id));
    assert.equal(await evaluate(solana.id, '2', beforeRefresh), 'skipped');
    const atCommit = Promise.withResolvers();
    const unlockPublisher = Promise.withResolvers();
    const atRuleLock = Promise.withResolvers();
    const delayedFanout = createThreatFanout(async () => {
      const client = await rules.connect();
      return {query: async (statement, params) => {
        if (statement === 'COMMIT') {atCommit.resolve(); await unlockPublisher.promise;}
        return client.query(statement, params);
      }, release: discard => client.release(discard)};
    }, (statement, params) => worker.query(statement, params));
    const delayedCorrelator = createDelegateCorrelator(async () => {
      const client = await worker.connect();
      return {query: (statement, params) => {
        const running = client.query(statement, params);
        if (statement.includes('pg_advisory_xact_lock_shared')) atRuleLock.resolve();
        return running;
      }, release: discard => client.release(discard)};
    });
    const publish = delayedFanout.accept({...revision, sequence: '3', state: 'retracted', delegates: []});
    let staleEvaluation;
    try {
      await Promise.race([atCommit.promise, publish.then(() => {throw new Error('missing publisher barrier');})]);
      staleEvaluation = delayedCorrelator({watchId: otherWatch.id, id: revision.id, cluster: 'devnet', sequence: '2', snapshotFence: fence(otherWatch.id)});
      await Promise.race([atRuleLock.promise, staleEvaluation.then(() => {throw new Error('missing evaluator lock');})]);
    } finally {unlockPublisher.resolve();}
    assert.equal(await publish, true);
    assert.equal(await staleEvaluation, 'skipped', 'an evaluator waiting behind a committed revision cannot write an obsolete result');
    assert.deepEqual(await fanout.nextPage(revision.id, 'devnet', '3', null, 5), expected,
      'existing exposure without any edge and previous scope both survive retraction targeting');
    assert.equal(await fanout.accept({...revision, sequence: '2'}), false);
    assert.deepEqual(await fanout.nextPage(revision.id, 'mainnet-beta', '3', null, 5), []);
    sql("ALTER TABLE sigil_cloud.delegate_exposure_outbox ADD CONSTRAINT synthetic_correction_failure CHECK (event_kind <> 'retracted')",
      'force retraction recording failure');
    await assert.rejects(() => evaluate(otherWatch.id, '3'), {constraint: 'synthetic_correction_failure'});
    assert.equal(sql(`SELECT revision FROM sigil_cloud.delegate_exposure_heads WHERE watch_id = '${otherWatch.id}'`, 'verify failed correction preserves prior projection'), '2');
    sql('ALTER TABLE sigil_cloud.delegate_exposure_outbox DROP CONSTRAINT synthetic_correction_failure', 'allow retraction publication');
    assert.equal(await evaluate(otherWatch.id, '3'), 'applied');
    assert.equal(await evaluate(otherWatch.id, '3'), 'unchanged');
    assert.equal(await evaluate(solana.id, '3'), 'applied');
    const corrected = await readHistory(account, solana.id);
    assert.equal(corrected.current[0].status, 'retracted');
    assert.equal(corrected.history[0].revision, '3');
    assert.equal(corrected.history.at(-1).status, 'matched');
    assert.equal(sql("SELECT string_agg(event_kind, ',' ORDER BY revision) FROM sigil_cloud.delegate_exposure_outbox WHERE superseded_at IS NULL",
      'read only current events'), 'corrected,retracted');
    assert.equal(await privateInbox.setOptIn(account, solana.id, false), true);
    assert.deepEqual(await privateInbox.read(account, solana.id), {optedIn: false, items: [], truncated: false});
    const afterInboxOptOut = await privateInbox.exportPage(account, solana.id, null);
    assert.equal(afterInboxOptOut.optedInAt, null);
    assert.deepEqual(afterInboxOptOut.items, []);
    assert.equal(await privateInbox.setOptIn(account, solana.id, true), true);
    assert.equal((await inbox(10)).recorded, 0, 'renewed consent does not revive earlier events');
    assert.equal(await store.remove(account, solana.id), true);
    assert.equal(await readHistory(account, solana.id), null);
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.inbox_items WHERE watch_id='${solana.id}'`, 'verify inbox deletion'), '0');
    assert.equal(await readArchive(account, solana.id, 'snapshots'), null);
    assert.equal(await store.remove(account, otherWatch.id), true);
    assert.equal(snapshotCount(), '0');
    assert.equal(revisionCount(), '0');
    assert.equal(eventCount(), '0');
    assert.equal(sql('SELECT count(*) FROM sigil_cloud.delegate_exposure_outbox', 'verify private correction rows also erased'), '0');
    assert.equal(workCount(), '0', 'opt-out removes durable reevaluation work');
    assert.deepEqual(await fanout.nextPage(revision.id, 'devnet', '3', null, 5), []);
    solana = await enroll();
    await queue.enqueue(solana.id);
    const [budgetLease] = await queue.claim(1);
    assert.equal(budgetLease?.watchId, solana.id, 'the provider fixture must claim its fresh Solana watch');
    const budget = () => createProviderBudget((statement, values) => worker.query(statement, values));
    let requests = 0;
    let limited = false;
    const mockFetch = async (_endpoint, init) => {
      requests++;
      if (limited) return new Response(null, {status: 429});
      const {id, method} = JSON.parse(init.body);
      return new Response(JSON.stringify({jsonrpc: '2.0', id, result: method === 'getGenesisHash'
        ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' : {context: {slot: 300}, value: []}}));
    };
    const adapter = createBudgetedSolanaReader(budget(), mockFetch);
    const budgetScan = createSolanaWalletWorker(queue, adapter);
    assert.equal(await budgetScan(budgetLease), 'deferred');
    assert.equal(requests, 0, 'paused profile must not dispatch provider transport');
    assert.equal(sql(`SELECT attempts FROM sigil_cloud.wallet_jobs WHERE watch_id='${solana.id}'`, 'read deferred attempt count'), '0');
    sql('UPDATE sigil_cloud.provider_budgets SET enabled=true, unit_cap=3', 'explicitly enable the synthetic provider fixture');
    assert.equal((await ownStatus()).state, 'degraded');
    assert.ok((await ownStatus()).nextDueAt, 'a deferred supported job has an earliest retry timestamp');
    for (const item of (await status(account)).watches.filter(item => item.watchId !== solana.id)) {
      assert.equal(item.state, 'unsupported');
      assert.equal(item.nextDueAt, null);
    }
    const target = {wallet: input.address, cluster: 'devnet'};
    await Promise.all([adapter(target, new AbortController().signal), adapter(target, new AbortController().signal)]);
    assert.equal(requests, 3, 'same process coalesces simultaneous reads for the same wallet and cluster');
    const devnet = async () => (await health()).sources.find(source => source.cluster === 'devnet').state;
    assert.equal(await devnet(), 'recent');
    const cap = await budget().reserveSolanaScan();
    assert.equal(cap, false, 'separate workers share the same exhausted PostgreSQL budget');
    sql("UPDATE sigil_cloud.provider_budgets SET window_start=window_start-interval '1 minute'", 'advance synthetic budget window');
    const grant = await Promise.all([budget().reserveSolanaScan(), budget().reserveSolanaScan()]);
    assert.equal(grant.filter(Boolean).length, 1, 'concurrent workers cannot overspend the shared budget');
    sql("UPDATE sigil_cloud.monitor_source_health SET progressed_at=clock_timestamp()-interval '3 minutes' WHERE cluster='devnet'", 'age staged finalized slot progress');
    sql("UPDATE sigil_cloud.provider_budgets SET window_start=window_start-interval '1 minute'", 'permit repeated-slot control');
    await adapter(target, new AbortController().signal);
    assert.equal(await devnet(), 'stale', 'repeated successful reads at the same slot do not refresh source progress');
    await assert.rejects(() => worker.query('UPDATE sigil_cloud.provider_budgets SET unit_cap=300'), {code: '42501'});
    sql("UPDATE sigil_cloud.provider_budgets SET window_start=window_start-interval '1 minute'", 'prepare rate-limit fixture');
    limited = true;
    await assert.rejects(() => adapter(target, new AbortController().signal), /staging_provider_deferred/);
    assert.equal(requests, 7, 'a rate-limited cluster probe stops the rest of the scan');
    assert.equal(await devnet(), 'degraded');
    sql("UPDATE sigil_cloud.provider_budgets SET window_start=window_start-interval '1 minute'", 'distinguish cooldown from used units');
    assert.equal(await budget().reserveSolanaScan(), false, '429 disables new admissions across workers even in a fresh window');
    assert.equal(await budget().tryDispatch(), 'paused', 'cooldown also denies an already-reserved request');
    sql(`UPDATE sigil_cloud.provider_budgets SET blocked_until=NULL,dispatch_interval_ms=2000,
      next_dispatch_at=NULL`, 'set isolated dispatch pacing');
    const dispatchPermits = await Promise.all([budget().tryDispatch(), budget().tryDispatch()]);
    assert.deepEqual(dispatchPermits.sort(), ['allowed', 'wait'], 'separate workers cannot dispatch in the same paced window');
    await assert.rejects(() => worker.query('UPDATE sigil_cloud.provider_budgets SET dispatch_interval_ms=NULL'), {code: '42501'});
    sql("UPDATE sigil_cloud.provider_budgets SET dispatch_interval_ms=NULL, units=0", 'prepare pause after probe');
    let beforePause = 0;
    const pauseAdapter = createBudgetedSolanaReader(budget(), async (_endpoint, init) => {
      beforePause++;
      const {id, method} = JSON.parse(init.body);
      assert.equal(method, 'getGenesisHash');
      sql('UPDATE sigil_cloud.provider_budgets SET enabled=false', 'pause while the cluster probe is in flight');
      return Response.json({jsonrpc: '2.0', id, result: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'});
    });
    await assert.rejects(() => pauseAdapter(target, new AbortController().signal), /staging_provider_deferred/);
    assert.equal(beforePause, 1, 'no account reads leave the process after pause');
    sql(`UPDATE sigil_cloud.wallet_jobs SET due_at=clock_timestamp() WHERE watch_id='${solana.id}'`, 'advance synthetic deferred scan');
    const [inFlight] = await queue.claim(1);
    assert.equal(inFlight.attempt, budgetLease.attempt, 'deferral consumes no retry allowance');
    mode = 'remove';
    assert.equal(await scan(inFlight), 'skipped');
    assert.equal(snapshotCount(), '0', 'late result must not survive opt-out during acquisition');
    await eraseAccount(account);
    assert.equal(await queue.complete(erasing), false);
    assert.equal(sql('SELECT count(*) FROM sigil_cloud.wallet_jobs', 'verify account erasure cancels all owned jobs'), '0');
    console.log('P12 PostgreSQL wallet queue: parallel claims, lease expiry/fencing, bounded retry/dead letter, opt-out and account erasure passed.');
    console.log('P12 Solana worker: scoped authority, incomplete reads, atomic persistence/acknowledgement and opt-out during scan passed.');
    console.log('P12 recurrence and outbox: duplicate/active generation rejection, non-regression, rollback, balance-only suppression and opt-out cleanup passed.');
    console.log('P12 threat targeting: indexed old/new scopes, exposure-only retraction candidate, paging, revision fences and role separation passed.');
    console.log('P12 correlation: concurrent revision fencing, stale snapshot refusal, deduplication, corrective outbox rollback and cleanup passed.');
    console.log('P12 durable targeting: cursor lock, atomic page rollback, restart, obsolete revision refusal and private job erasure passed.');
    console.log('P12 correlation execution: expired claim takeover, stale ack refusal, replay and fenced snapshot dispatch passed.');
    console.log('P12 provider budget: paused default, shared quota, same-process coalescing, global 429 cooldown and retry-neutral deferral passed.');
    console.log('P12 monitoring status: tenant boundary, paused/stale/degraded states, eligible retry and unsupported-scope refusal passed.');
    console.log('P12 monitoring history: tenant boundary, rule supersession, retraction history, stale snapshot and opt-out passed.');
    console.log('P12 reviewed delegate admission: signer verification, unsigned rejection, replay, conflict refusal and durable source receipt passed.');
    console.log('P13 private inbox: explicit consent, concurrent replay, atomic attribution correction and watch removal passed.');
  } finally {await Promise.all([worker.end(), app.end(), erase.end(), rules.end()]);}
}

function syntheticDelegateTokenAccount(balance = 500n, delegateByte = 8, owner = Buffer.alloc(32)) {
  const bytes = Buffer.alloc(165);
  bytes[0] = 7; // synthetic mint
  bytes.set(owner, 32);
  bytes.writeBigUInt64LE(balance, 64);
  bytes.writeUInt32LE(1, 72);
  bytes[76] = delegateByte;
  bytes[108] = 1; // initialized
  bytes.writeBigUInt64LE(250n, 121);
  return bytes.toString('base64');
}
