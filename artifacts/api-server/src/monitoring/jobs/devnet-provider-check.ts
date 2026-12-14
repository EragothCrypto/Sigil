import { setTimeout as delay } from 'node:timers/promises';
import { getBase64Encoder, isSome } from '@solana/kit';
import { getTokenDecoder, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { createSolanaRpc } from '../chains/solana/rpc.js';
import { evaluateSolanaWallet, TOKEN_2022_PROGRAM, validSolanaAddress } from '../chains/solana/wallet-state.js';

const methods = ['genesis', 'legacy_finalized', 'token2022_finalized'] as const;
type Method = typeof methods[number];
type Outcome = 'fixture_observed' | 'revocation_observed' | 'fixture_not_established' | 'finalized_progress_not_observed' | 'rate_limited' | 'unavailable';

// An operator-run smoke check, not a qualification verdict or a load test.
export async function checkDevnetProvider({wallet, delegate, revoked}: {wallet: string; delegate: string; revoked?: {account: string; mint: string}}, transport: typeof fetch,
  wait = async () => {await delay(250);}) {
  if (!validSolanaAddress(wallet) || !validSolanaAddress(delegate)) throw new Error('invalid_p12_control');
  if (revoked && (!validSolanaAddress(revoked.account) || !validSolanaAddress(revoked.mint))) throw new Error('invalid_p12_control');
  const latencies: Record<Method, number[]> = {genesis: [], legacy_finalized: [], token2022_finalized: []};
  let requests = 0;
  let completedSamples = 0;
  let limited = false;
  let first: [number, number] | null = null;
  let last: [number, number] | null = null;
  const summarize = (outcome: Outcome) => ({outcome, requests, completedSamples, methods: methods.map(method => {
    const times = latencies[method].sort((a, b) => a - b);
    const percentile = (p: number) => times.length ? Math.round(times[Math.ceil(times.length * p) - 1]) : null;
    return {method, samples: times.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95)};
  })});
  async function read<T>(method: Method, fn: () => Promise<T>) {
    if (requests) await wait();
    const start = performance.now();
    const result = await fn();
    latencies[method].push(performance.now() - start);
    return result;
  }
  try {
    for (let i = 0; i < 5; i++) {
      const rpc = createSolanaRpc('devnet', undefined, async (url, init) => {
        requests++;
        const result = await transport(url, init);
        if (result.status === 429) {
          limited = true;
          await result.body?.cancel().catch(() => {});
          throw new Error('p12_control_rate_limited');
        }
        return result;
      });
      await read('genesis', rpc.verifyCluster);
      const legacy = await read('legacy_finalized', () => rpc.readAccounts(wallet, TOKEN_PROGRAM_ADDRESS));
      const token2022 = await read('token2022_finalized', () => rpc.readAccounts(wallet, TOKEN_2022_PROGRAM));
      const report = evaluateSolanaWallet(wallet, 'devnet', {legacy, token2022});
      if (report.coverage.length !== 2 || report.coverage.some(item => item.status !== 'complete' || item.slot === null) ||
          (revoked ? !exactRevokedAccount(legacy, wallet, revoked) :
            !report.delegates.some(item => item.delegate === delegate && item.state === 'initialized' && BigInt(item.spendableRaw) > 0n))) {
        return summarize('fixture_not_established');
      }
      const slots: [number, number] = [report.coverage[0].slot!, report.coverage[1].slot!];
      if (last && (slots[0] < last[0] || slots[1] < last[1])) return summarize('finalized_progress_not_observed');
      first ??= slots;
      last = slots;
      completedSamples++;
    }
  } catch {return summarize(limited ? 'rate_limited' : 'unavailable');}
  return summarize(first && last && last[0] > first[0] && last[1] > first[1] ?
    (revoked ? 'revocation_observed' : 'fixture_observed') : 'finalized_progress_not_observed');
}

function exactRevokedAccount(read: Awaited<ReturnType<ReturnType<typeof createSolanaRpc>['readAccounts']>>, wallet: string,
  expected: {account: string; mint: string}) {
  if (!('accounts' in read)) return false;
  const matches = read.accounts.filter((row): row is {pubkey: string; account: {owner: string; data: [string, string]}} => {
    if (!row || typeof row !== 'object' || !('pubkey' in row) || row.pubkey !== expected.account || !('account' in row)) return false;
    const account = row.account;
    return !!account && typeof account === 'object' && 'owner' in account && account.owner === TOKEN_PROGRAM_ADDRESS &&
      'data' in account && Array.isArray(account.data) && typeof account.data[0] === 'string' && account.data[1] === 'base64';
  });
  if (matches.length !== 1) return false;
  const account = getTokenDecoder().decode(getBase64Encoder().encode(matches[0].account.data[0]));
  return account.owner === wallet && account.mint === expected.mint && account.amount > 0n &&
    !isSome(account.delegate) && account.delegatedAmount === 0n;
}
