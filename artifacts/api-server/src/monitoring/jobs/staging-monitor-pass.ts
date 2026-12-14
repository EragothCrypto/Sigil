import type {ConnectCloud} from '../cloud/account-transaction.js';
import type {SolanaCluster} from '../chains/solana/wallet-state.js';
import {createInboxMaterializer} from '../alerts/inbox-materializer.js';
import {createDurableThreatDispatch} from './durable-threat-dispatch.js';
import {recordWorkerTick} from './monitoring-status.js';
import {createBudgetedSolanaReader,createProviderBudget} from './provider-budget.js';
import {createSolanaWalletWorker} from './solana-worker.js';
import {createStagingCadence} from './staging-cadence.js';
import {createWalletJobQueue} from './wallet-queue.js';
import {createLocalScanAdmission} from './local-scan-admission.js';

const acquisitionBatches = 10;
const jobsPerBatch = 5;
const followupBatches = 5;
const followupSize = 20;
const stopLaunchingAfterMs = 30_000;

// This is a finite, process-local entry point. No request data, enabled-by-default
// timer, unawaited work, or fallback transport crosses this boundary.
export function createStagingMonitorPass(connect: ConnectCloud, transport: typeof fetch, clock = Date.now) {
  return buildPass(connect, transport, clock);
}

export function createLocalEntitlementMonitorPass(connect: ConnectCloud, transport: typeof fetch, clock = Date.now) {
  return buildPass(connect, transport, clock, undefined, true);
}

// Used only by the isolated local pilot. The regular invocation never enables inbox writes.
export function createLocalInboxMonitorPass(connect: ConnectCloud, transport: typeof fetch, clock = Date.now) {
  return buildPass(connect, transport, clock, createInboxMaterializer(connect, {requireActivePilot: true}));
}

function buildPass(connect: ConnectCloud, transport: typeof fetch, clock: () => number,
  inbox?: ReturnType<typeof createInboxMaterializer>, localEntitlements = false) {
  async function query<T extends Record<string, unknown>>(sql: string, params: readonly (string | number)[] = []) {
    const client = await connect();
    try {return await client.query<T>(sql, params.map(String));}
    finally {client.release();}
  }
  const cadence = createStagingCadence(connect, clock);
  const queue = createWalletJobQueue(query, {requireCadence: true});
  const scan = createSolanaWalletWorker(queue, createBudgetedSolanaReader(createProviderBudget(query), transport),
    localEntitlements ? createLocalScanAdmission(query) : undefined);
  const dispatch = createDurableThreatDispatch(connect);
  return async function runPass() {
    const started = performance.now();
    const counts = {queued: 0, stored: 0, deferred: 0, retried: 0, skipped: 0, failed: 0, correlations: 0, inboxRecorded: 0};
    async function mayContinue() {
      if (performance.now() - started >= stopLaunchingAfterMs) return false;
      const {rows} = await query(`
        SELECT c.profile FROM sigil_cloud.staging_monitor_cadence c
        JOIN sigil_cloud.provider_budgets b USING (profile)
        WHERE c.profile='solana-staging' AND c.enabled AND b.enabled
      `);
      return rows.length === 1;
    }
    if (!await mayContinue()) return counts;
    counts.queued = await cadence();
    await queue.reapExhausted(20);
    for (let batch = 0; batch < acquisitionBatches && await mayContinue(); batch++) {
      const jobs = await queue.claim(jobsPerBatch);
      if (!jobs.length) break;
      const results = await Promise.allSettled(jobs.map(scan));
      for (const outcome of results) {
        if (outcome.status === 'rejected') counts.failed++;
        else if (outcome.value === 'retry') counts.retried++;
        else counts[outcome.value]++;
      }
    }
    if (!await mayContinue()) return counts;
    const {rows: pending} = await query<{id: string; cluster: SolanaCluster; sequence: string}>(`
      SELECT h.threat_id AS id,h.cluster,h.sequence::text
      FROM sigil_cloud.delegate_fanout_cursors c
      JOIN sigil_cloud.delegate_threat_heads h USING (cluster,threat_id,sequence)
      WHERE NOT c.done ORDER BY c.created_at,h.cluster,h.threat_id LIMIT 5
    `);
    for (const candidate of pending) {
      if (!await mayContinue()) return counts;
      await dispatch.fanoutPage(candidate.id, candidate.cluster, candidate.sequence, followupSize);
    }
    for (let batch = 0; batch < followupBatches && await mayContinue(); batch++) {
      if (!(await dispatch.drainSnapshot(followupSize)).processed) break;
    }
    if (await mayContinue()) {
      const correlations = await dispatch.consume(followupSize);
      counts.correlations = correlations.settled;
      counts.failed += correlations.failed;
    }
    if (inbox && await mayContinue()) counts.inboxRecorded = (await inbox(followupSize)).recorded;
    if (await mayContinue()) await recordWorkerTick(query);
    return counts;
  };
}
