import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { setTimeout as delay } from 'node:timers/promises';
import { createSolanaRpc } from '../chains/solana/rpc.js';
import { TOKEN_2022_PROGRAM, validSolanaAddress, type ProgramRead } from '../chains/solana/wallet-state.js';
import type { SolanaTarget } from './wallet-queue.js';

type Query = (sql: string, params?: string[]) => Promise<{rows: unknown[]}>;
type Observation = {legacy: ProgramRead; token2022: ProgramRead};
const scanUnits = '3';
const expired = "window_start <= statement_timestamp() - interval '1 minute'";

export class ProviderDeferred extends Error {
  constructor() {super('staging_provider_deferred');}
}

export function createProviderBudget(query: Query) {
  return {
    async reserveSolanaScan() {
      // Reserve the maximum cost up front; unavailable provider calls are not refunded.
      const {rows} = await query(`
        UPDATE sigil_cloud.provider_budgets
        SET units=(CASE WHEN ${expired} THEN 0 ELSE units END)+$1::int,
            window_start=CASE WHEN ${expired} THEN statement_timestamp() ELSE window_start END
        WHERE profile='solana-staging' AND enabled AND (blocked_until IS NULL OR blocked_until<=statement_timestamp()) AND
          (CASE WHEN ${expired} THEN 0 ELSE units END)+$1::int<=unit_cap
        RETURNING profile
      `, [scanUnits]);
      return rows.length === 1;
    },
    async rateLimited() {
      await query(`
        UPDATE sigil_cloud.provider_budgets
        SET blocked_until=greatest(blocked_until,clock_timestamp()+interval '1 minute')
        WHERE profile='solana-staging'
      `);
    },
    async tryDispatch(): Promise<'allowed' | 'wait' | 'paused'> {
      const {rows: [row]} = await query(`
        WITH locked AS MATERIALIZED (
          SELECT profile,enabled,blocked_until,dispatch_interval_ms,next_dispatch_at
          FROM sigil_cloud.provider_budgets WHERE profile='solana-staging' FOR UPDATE
        ), gate AS MATERIALIZED (
          SELECT *,clock_timestamp() AS checked_at FROM locked
        ), permit AS (
          UPDATE sigil_cloud.provider_budgets b
          SET next_dispatch_at=g.checked_at+g.dispatch_interval_ms*interval '1 millisecond'
          FROM gate g WHERE b.profile=g.profile AND g.enabled AND coalesce(g.blocked_until<=g.checked_at,true)
            AND (g.dispatch_interval_ms IS NULL OR coalesce(g.next_dispatch_at<=g.checked_at,true))
          RETURNING b.profile
        )
        SELECT CASE WHEN EXISTS(SELECT 1 FROM permit) THEN 'allowed'
          WHEN EXISTS(SELECT 1 FROM gate WHERE enabled AND coalesce(blocked_until<=checked_at,true)) THEN 'wait'
          ELSE 'paused' END AS decision
      `);
      const decision = (row as {decision?: unknown} | undefined)?.decision;
      return decision === 'allowed' || decision === 'wait' ? decision : 'paused';
    },
    async verifiedSource(cluster: SolanaTarget['cluster'], slot: number) {
      const {rows} = await query(`
        INSERT INTO sigil_cloud.monitor_source_health AS h(cluster,highest_slot,verified_at,progressed_at)
        VALUES ($1,$2,clock_timestamp(),clock_timestamp())
        ON CONFLICT(cluster) DO UPDATE SET highest_slot=excluded.highest_slot,
          verified_at=greatest(h.verified_at,excluded.verified_at),
          progressed_at=CASE WHEN h.highest_slot IS NULL OR h.highest_slot<excluded.highest_slot
            THEN excluded.progressed_at ELSE h.progressed_at END
        WHERE h.highest_slot IS NULL OR h.highest_slot<=excluded.highest_slot RETURNING cluster
      `, [cluster, String(slot)]);
      return rows.length === 1;
    },
    async failedSource(cluster: SolanaTarget['cluster']) {
      await query(`
        INSERT INTO sigil_cloud.monitor_source_health AS h(cluster,failed_at) VALUES ($1,clock_timestamp())
        ON CONFLICT(cluster) DO UPDATE SET failed_at=greatest(h.failed_at,excluded.failed_at)
      `, [cluster]);
    },
  };
}

// The detached worker must explicitly supply a reviewed transport. No timer or live default here.
export function createBudgetedSolanaReader(budget: ReturnType<typeof createProviderBudget>, transport: typeof fetch) {
  const inFlight = new Map<string, Promise<Observation>>();
  return async function read(target: SolanaTarget, signal: AbortSignal): Promise<Observation> {
    signal.throwIfAborted();
    if (!validSolanaAddress(target.wallet) || !['mainnet-beta','devnet'].includes(target.cluster)) throw new Error('invalid_solana_worker_target');
    const key = target.cluster + ':' + target.wallet;
    const existing = inFlight.get(key);
    if (existing) return existing;
    if (inFlight.size >= 20) throw new ProviderDeferred();
    const acquisition = (async () => {
      if (!await budget.reserveSolanaScan()) throw new ProviderDeferred();
      let dispatchDeferred = false;
      let hitRateLimit = false;
      // Each caller's consent and publication are checked independently. Do not
      // abort a shared request when only one caller is cancelled.
      const rpc = createSolanaRpc(target.cluster, undefined, async (url, init) => {
        for (let attempt = 0; ; attempt++) {
          init?.signal?.throwIfAborted();
          const decision = await budget.tryDispatch();
          if (decision === 'allowed') break;
          if (decision === 'paused' || attempt >= 24) {
            dispatchDeferred = true;
            throw new ProviderDeferred();
          }
          await delay(100, undefined, {signal: init?.signal ?? undefined});
        }
        init?.signal?.throwIfAborted();
        const response = await transport(url, init);
        if (response.status !== 429) return response;
        hitRateLimit = true;
        await response.body?.cancel().catch(() => {});
        await budget.rateLimited();
        throw new ProviderDeferred();
      });
      try {
        await rpc.verifyCluster();
        const [legacy, token2022] = await Promise.all([
          rpc.readAccounts(target.wallet, TOKEN_PROGRAM_ADDRESS), rpc.readAccounts(target.wallet, TOKEN_2022_PROGRAM),
        ]);
        if (dispatchDeferred || hitRateLimit) throw new ProviderDeferred();
        if ('reason' in legacy || 'reason' in token2022 ||
            !await budget.verifiedSource(target.cluster, Math.min(legacy.slot, token2022.slot))) throw new Error('staging_source_slot_regression');
        return {legacy, token2022};
      } catch (cause) {
        if (hitRateLimit || !dispatchDeferred) await budget.failedSource(target.cluster);
        throw cause;
      }
    })();
    inFlight.set(key, acquisition);
    try {return await acquisition;} finally {inFlight.delete(key);}
  };
}
