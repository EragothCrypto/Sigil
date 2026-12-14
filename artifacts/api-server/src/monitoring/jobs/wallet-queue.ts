import { cloudAccountId as uuid } from '../cloud/account-transaction.js';
import type { SolanaCluster, SolanaScanReport } from '../chains/solana/wallet-state.js';
import type {scanEvmPermissions,ScanHistory} from '../chains/evm/wallet-state.js';

type Query = <T extends Record<string, unknown>>(sql: string, params?: readonly (string | number)[]) => Promise<{rows: T[]}>;
export type WalletLease = {watchId: string; fence: string; attempt: number};
export type SolanaTarget = {wallet: string; cluster: SolanaCluster};
export type EvmReport = Awaited<ReturnType<typeof scanEvmPermissions>>;
export type WalletSnapshot = {
  legacySlot: number; token2022Slot: number;
  evidence: {
    version: 'solana-ordinary-delegates-v1';
    delegates: Pick<SolanaScanReport['delegates'][number], 'account' | 'mint' | 'delegate' | 'balanceRaw' | 'delegatedRaw' | 'spendableRaw' | 'state'>[];
  };
};
type WalletFailure = 'provider_unavailable' | 'incomplete_snapshot' | 'worker_failed';
const failures = new Set<WalletFailure>(['provider_unavailable', 'incomplete_snapshot', 'worker_failed']);
const leaseLimit = 20;
const leaseSeconds = 60;

function boundedBatch(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > leaseLimit) throw new Error('invalid_wallet_batch');
  return count;
}

function leaseKey({watchId, fence}: WalletLease) {
  if (typeof watchId !== 'string' || !uuid.test(watchId) || typeof fence !== 'string' || !/^[1-9][0-9]{0,18}$/.test(fence) ||
      BigInt(fence) > 9223372036854775807n) throw new Error('invalid_wallet_lease');
  return [watchId, fence] as const;
}

const ownedLease = "watch_id = $1 AND fence = $2 AND state = 'leased' AND lease_until > clock_timestamp()";

export function createWalletJobQueue(query: Query, {requireCadence = false, profile = 'solana'}:
  {requireCadence?: boolean;profile?: 'solana'|'evm'} = {}) {
  const evmGate = (watch:string,lockForPublication=false) => `
    AND EXISTS (SELECT 1 FROM sigil_cloud.provider_budgets WHERE profile='evm-staging' AND enabled
      AND coalesce(blocked_until<=clock_timestamp(),true) ${lockForPublication ? 'FOR SHARE' : ''})
    AND EXISTS (SELECT 1 FROM sigil_cloud.evm_staging_cohort() AS cohort WHERE cohort.watch_id=${watch})
  `;
  const cadenceGate = (watch: string, lockForPublication = false) => profile==='evm' ? evmGate(watch,lockForPublication) : requireCadence ? `
    AND EXISTS (SELECT 1 FROM sigil_cloud.staging_monitor_cadence WHERE profile='solana-staging' AND enabled
      ${lockForPublication ? 'FOR SHARE' : ''})
    AND EXISTS (SELECT 1 FROM sigil_cloud.staging_cadence_cohort() AS cohort WHERE cohort.watch_id=${watch})
  ` : '';
  async function queueWatch(watchId: string, generation: string) {
    if (!uuid.test(watchId)) throw new Error('invalid_wallet_watch');
    try {
      const {rows} = await query(`
          INSERT INTO sigil_cloud.wallet_jobs AS job (watch_id, generation)
          SELECT w.id, $2::bigint FROM sigil_cloud.watches w WHERE w.id = $1
          ${profile==='evm' ? evmGate('w.id') : ''}
          ON CONFLICT (watch_id) DO UPDATE SET generation = excluded.generation, state = 'queued',
            attempts = 0, lease_until = NULL, due_at = clock_timestamp(), last_error = NULL
          WHERE job.state IN ('done','dead') AND job.generation < excluded.generation
          RETURNING watch_id
        `, [watchId, generation]);
      return rows.length === 1;
    } catch (cause) {
      // Opt-out may delete the watch between SELECT and the FK check.
      const error = cause as {code?: string; constraint?: string} | undefined;
      if (error?.code === '23503' && error.constraint === 'wallet_job_watch_fk') return false;
      throw cause;
    }
  }
  return {
    enqueue(watchId: string) {
      return queueWatch(watchId, '0');
    },
    async schedule(watchId: string, generation: string) {
      if (typeof generation !== 'string' || !/^[1-9][0-9]{0,18}$/.test(generation) ||
          BigInt(generation) > 9223372036854775807n) throw new Error('invalid_wallet_generation');
      return queueWatch(watchId, generation);
    },
    async claim(count: number) {
      const {rows} = await query<WalletLease>(`
        WITH candidates AS (
          SELECT watch_id FROM sigil_cloud.wallet_jobs job
          WHERE ((state = 'queued' AND due_at <= statement_timestamp())
             OR (state = 'leased' AND lease_until <= statement_timestamp() AND attempts < 3))
            ${cadenceGate('job.watch_id')}
          ORDER BY CASE WHEN state = 'leased' THEN lease_until ELSE due_at END, watch_id
          FOR UPDATE SKIP LOCKED LIMIT $1
        )
        UPDATE sigil_cloud.wallet_jobs AS job
        SET state = 'leased', attempts = job.attempts + 1, fence = job.fence + 1,
            lease_until = clock_timestamp() + make_interval(secs => $2)
        FROM candidates WHERE job.watch_id = candidates.watch_id
        RETURNING job.watch_id AS "watchId", job.fence::text AS fence, job.attempts AS attempt
      `, [boundedBatch(count), leaseSeconds]);
      return rows;
    },
    async complete(lease: WalletLease) {
      const {rows} = await query(`
        UPDATE sigil_cloud.wallet_jobs SET state = 'done', lease_until = NULL, last_error = NULL
        WHERE ${ownedLease} RETURNING watch_id
      `, leaseKey(lease));
      return rows.length === 1;
    },
    async authorizedSolanaTarget(lease: WalletLease) {
      if (profile==='evm') return null;
      const {rows: [target]} = await query<SolanaTarget>(
        `SELECT wallet, cluster FROM sigil_cloud.authorized_solana_watch($1,$2) WHERE true ${cadenceGate('$1')}`, leaseKey(lease));
      return target ?? null;
    },
    async publishSolanaSnapshot(lease: WalletLease, snapshot: WalletSnapshot) {
      if (profile==='evm') return false;
      // Serialize the pause decision with snapshot commit, not with remote acquisition.
      const {rows} = await query(`
        WITH authority AS MATERIALIZED (
          SELECT cluster FROM sigil_cloud.authorized_solana_watch($1,$2) WHERE true ${cadenceGate('$1', true)}
        ), acknowledged AS (
          UPDATE sigil_cloud.wallet_jobs SET state = 'done', lease_until = NULL, last_error = NULL
          FROM authority
          WHERE ${ownedLease}
            AND NOT EXISTS (SELECT 1 FROM sigil_cloud.wallet_snapshots s WHERE s.watch_id = $1
              AND (s.legacy_slot > $3 OR s.token2022_slot > $4 OR s.fence >= $2
                OR (s.legacy_slot = $3 AND s.evidence <> $5::jsonb)))
          RETURNING watch_id, fence, generation, authority.cluster,
            (SELECT evidence FROM sigil_cloud.wallet_snapshots WHERE watch_id = $1) AS previous
        ), latest AS (
          INSERT INTO sigil_cloud.wallet_snapshots (watch_id, fence, legacy_slot, token2022_slot, captured_at, evidence, cluster)
          SELECT watch_id, fence, $3::bigint, $4::bigint, clock_timestamp(), $5::jsonb, cluster FROM acknowledged
          ON CONFLICT (watch_id) DO UPDATE SET fence = excluded.fence, legacy_slot = excluded.legacy_slot,
            token2022_slot = excluded.token2022_slot, captured_at = excluded.captured_at, evidence = excluded.evidence, cluster = excluded.cluster
          RETURNING watch_id, fence, legacy_slot, token2022_slot, captured_at, evidence
        ), enqueue_recorrelation AS (
          INSERT INTO sigil_cloud.delegate_snapshot_inbox (watch_id,snapshot_fence) SELECT watch_id,fence FROM latest
          ON CONFLICT (watch_id) DO UPDATE SET snapshot_fence=excluded.snapshot_fence,queued_at=clock_timestamp()
        ), observed_edges AS MATERIALIZED (
          SELECT DISTINCT l.watch_id, a.cluster, entry->>'delegate' AS delegate
          FROM latest l JOIN acknowledged a USING (watch_id, fence)
          CROSS JOIN LATERAL jsonb_array_elements(l.evidence->'delegates') AS entry
        ), removed_edges AS (
          DELETE FROM sigil_cloud.wallet_delegate_edges AS edge USING latest
          WHERE edge.watch_id = latest.watch_id
            AND NOT EXISTS (SELECT 1 FROM observed_edges e WHERE e.watch_id = edge.watch_id AND e.delegate = edge.delegate)
        ), added_edges AS (
          INSERT INTO sigil_cloud.wallet_delegate_edges (watch_id, cluster, delegate)
          SELECT watch_id, cluster, delegate FROM observed_edges ON CONFLICT DO NOTHING
        ), revision AS (
          INSERT INTO sigil_cloud.wallet_snapshot_revisions
            (watch_id, fence, generation, legacy_slot, token2022_slot, captured_at, evidence)
          SELECT l.watch_id, l.fence, a.generation, l.legacy_slot, l.token2022_slot, l.captured_at, l.evidence
          FROM latest l JOIN acknowledged a USING (watch_id, fence)
          WHERE a.previous->>'version' IS DISTINCT FROM l.evidence->>'version'
            OR sigil_cloud.ordinary_delegate_inventory(a.previous) IS DISTINCT FROM sigil_cloud.ordinary_delegate_inventory(l.evidence)
          RETURNING watch_id, fence, evidence
        ), event AS (
          INSERT INTO sigil_cloud.delegate_change_outbox (watch_id, fence, event_kind)
          SELECT r.watch_id, r.fence, 'delegate_inventory_changed' FROM revision r JOIN acknowledged a USING (watch_id, fence)
          WHERE a.previous->>'version' = r.evidence->>'version'
        )
        SELECT watch_id FROM latest
      `, [...leaseKey(lease), snapshot.legacySlot, snapshot.token2022Slot, JSON.stringify(snapshot.evidence)]);
      return rows.length === 1;
    },
    async authorizedEvmTarget(lease:WalletLease) {
      if (profile!=='evm') return null;
      const {rows:[target]} = await query<{wallet:string;history:ScanHistory}>(`
        SELECT a.wallet,jsonb_build_object('tracking',s.evidence->'tracking','proxyBaseline',s.evidence->'proxyBaseline') AS history
        FROM sigil_cloud.authorized_evm_watch($1,$2) a
        LEFT JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=$1 WHERE true ${evmGate('$1')}
      `,leaseKey(lease));
      return target ?? null;
    },
    async publishEvmSnapshot(lease:WalletLease, report:EvmReport) {
      if (profile!=='evm' || report.chain!=='eip155:1' || !report.anchor || !report.discovery ||
          (!['review','no_match','partial'].includes(report.status) && !(report.status==='unavailable' && report.tracking))) return false;
      const {wallet, ...evidence} = report;
      const {rows} = await query(`
        WITH authority AS MATERIALIZED (
          SELECT wallet FROM sigil_cloud.authorized_evm_watch($1,$2) WHERE wallet=$6 ${evmGate('$1',true)}
        ), acknowledged AS (
          UPDATE sigil_cloud.wallet_jobs SET state='done',lease_until=NULL,last_error=NULL
          FROM authority WHERE ${ownedLease}
          AND NOT EXISTS (SELECT 1 FROM sigil_cloud.wallet_snapshots s WHERE s.watch_id=$1
            AND (s.fence >= $2 OR s.evm_block IS NULL OR s.evm_block > $3::bigint
              OR (s.evm_block=$3::bigint AND s.evm_block_hash<>$4)))
          RETURNING watch_id,fence,generation,
            (SELECT evidence FROM sigil_cloud.wallet_snapshots WHERE watch_id=$1) AS previous
        ), latest AS (
          INSERT INTO sigil_cloud.wallet_snapshots(watch_id,fence,evm_block,evm_block_hash,captured_at,evidence)
          SELECT watch_id,fence,$3::bigint,$4,clock_timestamp(),$5::jsonb FROM acknowledged
          ON CONFLICT(watch_id) DO UPDATE SET fence=excluded.fence,evm_block=excluded.evm_block,
            evm_block_hash=excluded.evm_block_hash,captured_at=excluded.captured_at,evidence=excluded.evidence
          RETURNING watch_id,fence,evm_block,evm_block_hash,captured_at,evidence
        ), revision AS (
          INSERT INTO sigil_cloud.wallet_snapshot_revisions(watch_id,fence,generation,evm_block,evm_block_hash,captured_at,evidence)
          SELECT l.watch_id,l.fence,a.generation,l.evm_block,l.evm_block_hash,l.captured_at,l.evidence
          FROM latest l JOIN acknowledged a USING(watch_id,fence)
          WHERE a.previous IS DISTINCT FROM l.evidence
        )
        SELECT watch_id FROM latest
      `,[...leaseKey(lease),report.anchor.number,report.anchor.hash,JSON.stringify(evidence),wallet]);
      return rows.length === 1;
    },
    async fail(lease: WalletLease, reason: WalletFailure) {
      if (!failures.has(reason)) throw new Error('invalid_wallet_failure');
      const {rows} = await query(`
        UPDATE sigil_cloud.wallet_jobs
        SET state = CASE WHEN attempts = 3 THEN 'dead' ELSE 'queued' END,
            lease_until = NULL, due_at = clock_timestamp() + make_interval(secs => 5 * (1 << (attempts - 1))),
            last_error = $3
        WHERE ${ownedLease} RETURNING watch_id
      `, [...leaseKey(lease), reason]);
      return rows.length === 1;
    },
    async deferForProvider(lease: WalletLease) {
      const {rows} = await query(`
        UPDATE sigil_cloud.wallet_jobs SET state='queued', lease_until=NULL, attempts=attempts-1,
          due_at=clock_timestamp()+interval '1 minute', last_error='provider_deferred'
        WHERE ${ownedLease} RETURNING watch_id
      `, leaseKey(lease));
      return rows.length === 1;
    },
    async deferForEntitlement(lease: WalletLease, cooldown: boolean) {
      const {rows} = await query(`
        UPDATE sigil_cloud.wallet_jobs SET state='queued', lease_until=NULL, attempts=attempts-1,
          due_at=clock_timestamp()+make_interval(mins=>$3::integer), last_error=NULL
        WHERE ${ownedLease} RETURNING watch_id
      `, [...leaseKey(lease), cooldown ? 60 : 5]);
      return rows.length === 1;
    },
    async reapExhausted(count: number) {
      const {rows} = await query(`
        WITH expired AS (
          SELECT watch_id FROM sigil_cloud.wallet_jobs WHERE state = 'leased' AND attempts = 3
            AND lease_until <= statement_timestamp() ${cadenceGate('wallet_jobs.watch_id')}
          ORDER BY lease_until, watch_id FOR UPDATE SKIP LOCKED LIMIT $1
        )
        UPDATE sigil_cloud.wallet_jobs AS job SET state = 'dead', lease_until = NULL, last_error = 'lease_expired'
        FROM expired WHERE expired.watch_id = job.watch_id RETURNING job.watch_id
      `, [boundedBatch(count)]);
      return rows.length;
    },
  };
}
