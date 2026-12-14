import { evaluateSolanaWallet, type ProgramRead } from '../chains/solana/wallet-state.js';
import type { SolanaTarget, WalletLease, WalletSnapshot, createWalletJobQueue } from './wallet-queue.js';
import { ProviderDeferred } from './provider-budget.js';

type Read = (target: SolanaTarget, signal: AbortSignal) => Promise<{legacy: ProgramRead; token2022: ProgramRead}>;
const readTimeoutMs = 20_000;

async function boundedRead(read: Read, target: SolanaTarget) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {controller.abort(); reject(new Error('cloud_read_timeout'));}, readTimeoutMs);
    });
    return await Promise.race([read(target, controller.signal), timeout]);
  } finally {clearTimeout(timer);}
}

export function createSolanaWalletWorker(queue: ReturnType<typeof createWalletJobQueue>, read: Read,
  reserve?: (lease: WalletLease) => Promise<'reserved' | 'stale' | 'unavailable' | 'cooldown'>) {
  return async function scanLease(lease: WalletLease): Promise<'skipped' | 'retry' | 'stored' | 'deferred'> {
    const target = await queue.authorizedSolanaTarget(lease);
    if (!target) return 'skipped';
    if (reserve) {
      const admission = await reserve(lease).catch(() => 'unavailable' as const);
      if (admission === 'stale') return 'skipped';
      if (admission !== 'reserved') return await queue.deferForEntitlement(lease, admission === 'cooldown') ? 'deferred' : 'skipped';
    }
    let observation;
    try {observation = await boundedRead(read, target);}
    catch (error) {
      if (error instanceof ProviderDeferred) return await queue.deferForProvider(lease) ? 'deferred' : 'skipped';
      return await queue.fail(lease, 'provider_unavailable') ? 'retry' : 'skipped';
    }
    const report = evaluateSolanaWallet(target.wallet, target.cluster, observation);
    const [legacy, token2022] = report.coverage;
    if (legacy?.status !== 'complete' || legacy.slot === null || token2022?.status !== 'complete' || token2022.slot === null) {
      return await queue.fail(lease, 'incomplete_snapshot') ? 'retry' : 'skipped';
    }
    const snapshot: WalletSnapshot = {
      legacySlot: legacy.slot, token2022Slot: token2022.slot,
      evidence: {version: 'solana-ordinary-delegates-v1', delegates: report.delegates.map(
        ({account, mint, delegate, balanceRaw, delegatedRaw, spendableRaw, state}) =>
          ({account, mint, delegate, balanceRaw, delegatedRaw, spendableRaw, state}))},
    };
    return await queue.publishSolanaSnapshot(lease, snapshot) ? 'stored' : 'skipped';
  };
}
