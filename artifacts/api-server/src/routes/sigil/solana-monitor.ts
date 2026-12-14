import { Router, type IRouter } from 'express';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { createSolanaRpc } from '../../monitoring/chains/solana/rpc.js';
import { evaluateMintAuthorities, MAX_MINT_ACCOUNTS, unavailableMintAuthorities } from '../../monitoring/chains/solana/mint-state.js';
import { readToken2022Authorities } from '../../monitoring/chains/solana/token-extensions.js';
import { evaluateSolanaWallet, validSolanaAddress, TOKEN_2022_PROGRAM, type ProgramRead, type SolanaCluster } from '../../monitoring/chains/solana/wallet-state.js';

export async function scanSolanaWallet(wallet: string, cluster: SolanaCluster, signal?: AbortSignal) {
  const rpc = createSolanaRpc(cluster, signal);
  const ownerUnavailable = {status: 'unavailable' as const, account: wallet, owner: null, slot: null};
  try { await rpc.verifyCluster(); }
  catch {
    const unavailable = {reason: 'solana_cluster_unavailable'};
    return {...evaluateSolanaWallet(wallet, cluster, {legacy: unavailable, token2022: unavailable}), mintAuthorities: unavailableMintAuthorities(),
      token2022Authorities: await readToken2022Authorities(wallet, unavailable, rpc.readMints), walletOwner: ownerUnavailable};
  }
  const read = async (program: string): Promise<ProgramRead> => {
    try { return await rpc.readAccounts(wallet, program); }
    catch { return {reason: 'solana_rpc_unavailable'}; }
  };
  const readOwner = async () => {
    try { return await rpc.readWalletOwner(wallet); }
    catch { return ownerUnavailable; }
  };
  const [legacy, token2022, walletOwner] = await Promise.all([read(TOKEN_PROGRAM_ADDRESS), read(TOKEN_2022_PROGRAM), readOwner()]);
  const report = evaluateSolanaWallet(wallet, cluster, {legacy, token2022});
  const coverage = report.coverage[0];
  const mints = [...new Set(report.closeAuthorities.accounts.map(account => account.mint))].sort();
  const readLegacyMints = async () => {
    if (coverage.status !== 'complete' || coverage.slot === null || mints.length > MAX_MINT_ACCOUNTS) return unavailableMintAuthorities();
    try {
      const mintRead = mints.length ? await rpc.readMints(mints, coverage.slot) : {slot: coverage.slot, accounts: []};
      return evaluateMintAuthorities(mints, mintRead, coverage.slot);
    } catch { return unavailableMintAuthorities(); }
  };
  const [mintAuthorities, token2022Authorities] = await Promise.all([
    readLegacyMints(), readToken2022Authorities(wallet, token2022, rpc.readMints),
  ]);
  return {...report, mintAuthorities, token2022Authorities, walletOwner};
}
const router: IRouter = Router();
router.post('/monitor/v2/solana/scan', async (req, res) => {
  const body = req.body as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {res.status(400).json({error: 'invalid_solana_input', message: 'Enter a Solana wallet address and supported cluster.'}); return;}
  const {wallet, cluster} = body as Record<string, unknown>;
  if (!validSolanaAddress(wallet) || (cluster !== 'devnet' && cluster !== 'mainnet-beta')) {res.status(400).json({error: 'invalid_solana_input', message: 'Enter a complete Solana wallet address and supported cluster.'}); return;}
  const controller = new AbortController();
  const aborted = () => controller.abort();
  const closed = () => {if (!res.writableEnded) controller.abort();};
  req.on('aborted', aborted); res.on('close', closed);
  try {
    if (req.aborted || res.destroyed) controller.abort();
    const report = await scanSolanaWallet(wallet, cluster, controller.signal);
    if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(report);
  } finally {req.off('aborted', aborted); res.off('close', closed);}
});
export default router;
