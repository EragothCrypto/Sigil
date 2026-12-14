import { DFX_SCOPE, type DfxPosition } from './dfx-position.js';
import { collectFinalizedHistory } from './history-evidence.js';
import { createSolanaRpc, scanDfxPosition } from './rpc.js';
import { validSolanaAddress, type SolanaCluster } from './wallet-state.js';

type History = Awaited<ReturnType<typeof collectFinalizedHistory>>;
type Request = {wallet: string; cluster: SolanaCluster};

export function makeDfxReport(request: Request, position: DfxPosition, history: History | null) {
  if (!validSolanaAddress(request.wallet)) throw new Error('invalid_dfx_wallet');
  const current = request.cluster === DFX_SCOPE.cluster ? position : {state: 'unsupported'} as const;
  const activity = current.state === 'unsupported' ? null : history;
  return {
    reportVersion: 'solana-dfx-report-v1' as const,
    wallet: request.wallet,
    network: request.cluster,
    scope: DFX_SCOPE,
    status: current.state === 'no_match' && activity?.observed.length ? 'historical_activity' as const : current.state,
    current,
    history: activity,
  };
}

export async function scanDfxReport(request: Request, {includeHistory = false, signal, transport}:
  {includeHistory?: boolean; signal?: AbortSignal; transport?: typeof fetch} = {}) {
  if (!validSolanaAddress(request.wallet)) throw new Error('invalid_dfx_wallet');
  if (request.cluster !== DFX_SCOPE.cluster) return makeDfxReport(request, {state: 'unsupported'}, null);
  const deadline = AbortSignal.any([AbortSignal.timeout(22_000), ...(signal ? [signal] : [])]);
  const current = await scanDfxPosition(request.wallet, request.cluster, deadline, transport);
  if (!includeHistory) return makeDfxReport(request, current, null);
  let history: History;
  try {
    // Current position and history have separate fixed request budgets and share a report deadline.
    const rpc = createSolanaRpc(request.cluster, deadline, transport);
    await rpc.verifyCluster();
    history = await collectFinalizedHistory({wallet: request.wallet, program: DFX_SCOPE.program}, rpc);
  } catch {
    history = {coverage: 'unavailable', pagesRead: 0, signaturesChecked: 0, receiptsRead: 0,
      observed: [], next: null, gaps: ['page_unavailable']};
  }
  return makeDfxReport(request, current, history);
}
