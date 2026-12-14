import { ScanSolanaWalletResponse } from '@workspace/api-zod';
import { z } from 'zod';

export const LEGACY_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const schema = ScanSolanaWalletResponse.extend({generatedAt: z.string().datetime()});
export type SolanaReport = z.infer<typeof schema>;
export type SolanaCluster = 'mainnet-beta' | 'devnet';
export const SOLANA_EXAMPLE_WALLET = 'A1TMhSGzQxMr1TboBKtgixKz1sS6REASMxPo1qsyTSJd';

export function parseSolanaReport(value: unknown, wallet: string, cluster: SolanaCluster): SolanaReport | null {
  const now = Date.now();
  const report = parseArchivedSolanaReport(value, now - 120000, now + 60000);
  return report?.wallet === wallet && report.cluster === cluster ? report : null;
}

export function parseArchivedSolanaReport(value: unknown, earliest: number, latest: number): SolanaReport | null {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return null;
  const r = parsed.data;
  const generatedAt = Date.parse(r.generatedAt);
  if (!Number.isFinite(generatedAt) || generatedAt < earliest || generatedAt > latest) return null;
  const [legacy, token2022] = r.coverage;
  if (legacy.program !== LEGACY_TOKEN_PROGRAM || token2022.program !== TOKEN_2022_PROGRAM) return null;
  const owner = r.walletOwner;
  if (owner && (owner.account !== r.wallet ||
      (owner.status === 'observed' ? owner.owner === null || owner.slot === null
        : owner.owner !== null || (owner.status === 'missing' ? owner.slot === null : owner.slot !== null)))) return null;
  for (const c of r.coverage) {
    if (c.status === 'unavailable' ? c.slot !== null || c.accountCount !== null : c.slot === null || c.accountCount === null) return null;
  }
  if (legacy.status === 'unsupported' || (legacy.status === 'complete' && legacy.accountCount !== r.accountsChecked)) return null;
  if (r.accountsChecked > (legacy.accountCount ?? 0) || r.delegates.length > r.accountsChecked) return null;
  if (token2022.status === 'complete' && token2022.accountCount !== 0) return null;
  if (token2022.status === 'unsupported' && !token2022.accountCount) return null;
  const slots = r.coverage.flatMap(c => c.slot === null ? [] : [c.slot]);
  if (slots.length ? !r.slotRange || r.slotRange.min !== Math.min(...slots) || r.slotRange.max !== Math.max(...slots) : r.slotRange !== null) return null;
  const expected = r.delegates.length ? 'review' : legacy.status === 'unavailable' ? 'unavailable' : r.coverage.some(c => c.status !== 'complete') ? 'partial' : 'no_delegates_found';
  if (r.status !== expected || new Set(r.delegates.map(d => d.account)).size !== r.delegates.length) return null;
  const max = 18446744073709551615n;
  const authorities = r.closeAuthorities && new Map(r.closeAuthorities.accounts.map(row => [row.account, row.mint]));
  if (authorities && (r.closeAuthorities?.accounts.length !== r.accountsChecked || authorities.size !== r.accountsChecked)) return null;
  const mintEvidence = r.mintAuthorities;
  if (mintEvidence) {
    if (mintEvidence.status === 'unavailable') {
      if (mintEvidence.slot !== null || mintEvidence.mints.length) return null;
    } else {
      const scopedMints = new Set(authorities?.values());
      const observed = new Set(mintEvidence.mints.map(row => row.mint));
      if (!authorities || legacy.status !== 'complete' || legacy.slot === null || mintEvidence.slot === null ||
          mintEvidence.slot < legacy.slot || observed.size !== mintEvidence.mints.length ||
          [...observed].some(mint => !scopedMints.has(mint)) ||
          (mintEvidence.status === 'complete' && observed.size !== scopedMints.size) ||
          (mintEvidence.status === 'partial' && observed.size >= scopedMints.size)) return null;
    }
  }
  const tokenEvidence = r.token2022Authorities;
  if (tokenEvidence) {
    const {status, accountSlot, mintSlot, accounts, mints} = tokenEvidence;
    if (status === 'unavailable') {
      if (token2022.status !== 'unavailable' || accountSlot !== null || mintSlot !== null || accounts.length || mints.length) return null;
    } else {
      if (accountSlot === null || accountSlot !== token2022.slot ||
          (mintSlot !== null && mintSlot < accountSlot) || (mintSlot === null && mints.length) ||
          (accounts.length && accounts.length !== token2022.accountCount) ||
          new Set(accounts.map(row => row.account)).size !== accounts.length ||
          accounts.some(row => authorities?.has(row.account) || new Set(row.extensions).size !== row.extensions.length)) return null;
      const scopedMints = new Set(accounts.map(row => row.mint));
      const observed = new Set(mints.map(row => row.mint));
      if (observed.size !== mints.length || (mintSlot !== null && !scopedMints.size) ||
          mints.some(row => !scopedMints.has(row.mint) || new Set(row.extensions).size !== row.extensions.length ||
            (row.permanentDelegate !== null && !row.extensions.includes('PermanentDelegate')) ||
            (row.mintCloseAuthority !== null && !row.extensions.includes('MintCloseAuthority')) ||
            ((row.transferHookProgram !== null || row.transferHookAuthority !== null) && !row.extensions.includes('TransferHook')))) return null;
      const complete = accounts.length === token2022.accountCount && observed.size === scopedMints.size;
      if ((status === 'complete') !== complete) return null;
    }
  }
  for (const d of r.delegates) {
    if (authorities && authorities.get(d.account) !== d.mint) return null;
    if (d.program !== LEGACY_TOKEN_PROGRAM || d.slot !== legacy.slot || [d.balanceRaw, d.delegatedRaw, d.spendableRaw].some(n => BigInt(n) > max)) return null;
    const balance = BigInt(d.balanceRaw); const delegated = BigInt(d.delegatedRaw);
    const spendable = d.state === 'frozen' ? 0n : balance < delegated ? balance : delegated;
    const reason = d.state === 'frozen' ? 'frozen_account_review' : spendable === 0n ? 'delegate_present_no_current_spendable_units' : 'ordinary_delegate_review';
    if (BigInt(d.spendableRaw) !== spendable || d.reviewReason !== reason) return null;
  }
  return r;
}
