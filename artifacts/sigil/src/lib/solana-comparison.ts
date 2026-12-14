import { LEGACY_TOKEN_PROGRAM, type SolanaReport } from './solana-report';

type Delegate = SolanaReport['delegates'][number];
type CloseAuthority = NonNullable<SolanaReport['closeAuthorities']>['accounts'][number];
type CloseAuthorityDiff = {changes: {account: string; before: string | null; after: string | null}[]; unmatched: number; compared: number};
type MintAuthorities = NonNullable<SolanaReport['mintAuthorities']>;
export type Token2022Authorities = NonNullable<SolanaReport['token2022Authorities']>;
export const TOKEN_2022_MINT_FIELDS = [
  ['mintAuthority', 'Mint authority'], ['freezeAuthority', 'Freeze authority'], ['mintCloseAuthority', 'Mint close authority'],
  ['permanentDelegate', 'Permanent delegate'], ['transferHookAuthority', 'Transfer hook authority'], ['transferHookProgram', 'Transfer hook program'],
] as const;
type Token2022Change = {address: string; role: string; before: string | null; after: string | null};
export type Token2022Comparison =
  | {status: 'baseline' | 'unavailable'; baseline: SolanaReport | null}
  | {status: 'compared'; baseline: SolanaReport; changes: Token2022Change[]; unmatched: number; compared: number; beforeSlot: number; afterSlot: number};

export function compareToken2022Scan(baseline: SolanaReport | null, current: SolanaReport | null): Token2022Comparison {
  const unavailable = {status: 'unavailable' as const, baseline};
  const after = current?.token2022Authorities;
  if (!current || current.commitment !== 'finalized' || after?.status !== 'complete' || after.accountSlot === null) return unavailable;
  if (!baseline) return {status: 'baseline', baseline: current};
  const before = baseline.token2022Authorities;
  if (baseline.wallet !== current.wallet || baseline.cluster !== current.cluster || baseline.commitment !== current.commitment ||
      baseline.reportVersion !== current.reportVersion || before?.status !== 'complete' || before.version !== after.version ||
      before.accountSlot === null || after.accountSlot <= before.accountSlot ||
      (after.mintSlot ?? after.accountSlot) <= (before.mintSlot ?? before.accountSlot)) return unavailable;

  const changes: Token2022Change[] = [];
  let unmatched = 0;
  let compared = 0;
  function compareRows<T>(a: T[], b: T[], identity: (row: T) => string, visit: (old: T, next: T, key: string) => boolean) {
    const previous = new Map(a.map(row => [identity(row), row]));
    const latest = new Map(b.map(row => [identity(row), row]));
    for (const key of [...new Set([...previous.keys(), ...latest.keys()])].sort()) {
      const old = previous.get(key);
      const next = latest.get(key);
      if (old && next && visit(old, next, key)) compared++;
      else unmatched++;
    }
  }
  function changed(address: string, role: string, before: string | null, after: string | null) {
    if (before !== after) changes.push({address, role, before, after});
  }
  compareRows(before.accounts, after.accounts, row => row.account, (a, b, key) => {
    if (a.mint !== b.mint) return false;
    changed(key, 'Account close authority', a.closeAuthority, b.closeAuthority);
    changed(key, 'Account state', a.state, b.state);
    return true;
  });
  compareRows(before.mints, after.mints, row => row.mint, (a, b, key) => {
    for (const [field, label] of TOKEN_2022_MINT_FIELDS) changed(key, label, a[field], b[field]);
    return true;
  });
  return {status: 'compared', baseline: current, changes, compared, unmatched, beforeSlot: before.accountSlot, afterSlot: after.accountSlot};
}
type MintAuthorityDiff = {beforeSlot: number; afterSlot: number; compared: number; unmatched: number;
  changes: {mint: string; role: 'mintAuthority' | 'freezeAuthority'; before: string | null; after: string | null}[]};
type Change = {
  account: string;
  kind: 'added' | 'no_longer_observed' | 'replaced' | 'allowance_changed' | 'account_state_changed';
  before?: Delegate;
  after?: Delegate;
};

export type SolanaComparison =
  | {status: 'baseline'; baseline: SolanaReport; slot: number}
  | {status: 'compared'; baseline: SolanaReport; beforeSlot: number; afterSlot: number; changes: Change[];
    closeAuthorityDiff: CloseAuthorityDiff | null; mintAuthorityDiff: MintAuthorityDiff | null; mintBaseline: MintAuthorities | undefined}
  | {status: 'unavailable'; baseline: SolanaReport | null; reason: 'scan_failed' | 'legacy_incomplete' | 'scope_mismatch' | 'slot_not_newer' | 'mint_mismatch'};

function legacySlot(report: SolanaReport) {
  const coverage = report.coverage.find(c => c.program === LEGACY_TOKEN_PROGRAM);
  return coverage?.status === 'complete' ? coverage.slot : null;
}

function compareCloseAuthorities(before: CloseAuthority[], after: CloseAuthority[]): CloseAuthorityDiff {
  const previous = new Map(before.map(row => [row.account, row]));
  const latest = new Map(after.map(row => [row.account, row]));
  const changes: CloseAuthorityDiff['changes'] = [];
  let unmatched = 0;
  let compared = 0;
  for (const account of [...new Set([...previous.keys(), ...latest.keys()])].sort()) {
    const a = previous.get(account);
    const b = latest.get(account);
    if (!a || !b || a.mint !== b.mint) {
      unmatched++;
      continue;
    }
    compared++;
    if (a.authority !== b.authority) changes.push({account, before: a.authority, after: b.authority});
  }
  return {changes, unmatched, compared};
}

function compareMintAuthorities(before: MintAuthorities | undefined, after: MintAuthorities | undefined): MintAuthorityDiff | null {
  if (before?.status !== 'complete' || after?.status !== 'complete' || before.version !== after.version ||
      before.slot === null || after.slot === null || after.slot <= before.slot) return null;
  const previous = new Map(before.mints.map(row => [row.mint, row]));
  const latest = new Map(after.mints.map(row => [row.mint, row]));
  const result: MintAuthorityDiff = {beforeSlot: before.slot, afterSlot: after.slot, compared: 0, unmatched: 0, changes: []};
  for (const mint of [...new Set([...previous.keys(), ...latest.keys()])].sort()) {
    const a = previous.get(mint);
    const b = latest.get(mint);
    if (!a || !b) {
      result.unmatched++;
      continue;
    }
    result.compared++;
    for (const role of ['mintAuthority', 'freezeAuthority'] as const) {
      if (a[role] !== b[role]) result.changes.push({mint, role, before: a[role], after: b[role]});
    }
  }
  return result;
}

export function compareSolanaScan(baseline: SolanaReport | null, current: SolanaReport | null, priorMint?: MintAuthorities): SolanaComparison {
  if (!current) return {status: 'unavailable', baseline, reason: 'scan_failed'};
  if (current.reportVersion !== 'solana-manual-v1' || current.commitment !== 'finalized' ||
      (baseline && (baseline.reportVersion !== current.reportVersion || baseline.commitment !== current.commitment ||
        baseline.wallet !== current.wallet || baseline.cluster !== current.cluster))) {
    return {status: 'unavailable', baseline, reason: 'scope_mismatch'};
  }
  const afterSlot = legacySlot(current);
  if (afterSlot === null) return {status: 'unavailable', baseline, reason: 'legacy_incomplete'};
  if (!baseline) return {status: 'baseline', baseline: current, slot: afterSlot};
  const beforeSlot = legacySlot(baseline);
  if (beforeSlot === null) return {status: 'unavailable', baseline, reason: 'legacy_incomplete'};
  if (afterSlot <= beforeSlot) return {status: 'unavailable', baseline, reason: 'slot_not_newer'};

  const previous = new Map(baseline.delegates.map(d => [d.account, d]));
  const latest = new Map(current.delegates.map(d => [d.account, d]));
  const accounts = [...new Set([...previous.keys(), ...latest.keys()])].sort();
  const changes: Change[] = [];
  for (const account of accounts) {
    const before = previous.get(account);
    const after = latest.get(account);
    if (!before) changes.push({account, kind: 'added', after});
    else if (!after) changes.push({account, kind: 'no_longer_observed', before});
    else if (before.mint !== after.mint) return {status: 'unavailable', baseline, reason: 'mint_mismatch'};
    else if (before.delegate !== after.delegate) changes.push({account, kind: 'replaced', before, after});
    else if (BigInt(before.delegatedRaw) !== BigInt(after.delegatedRaw)) changes.push({account, kind: 'allowance_changed', before, after});
    else if (before.state !== after.state) changes.push({account, kind: 'account_state_changed', before, after});
  }
  const closeAuthorityDiff = baseline.closeAuthorities && current.closeAuthorities &&
    baseline.closeAuthorities.version === current.closeAuthorities.version
    ? compareCloseAuthorities(baseline.closeAuthorities.accounts, current.closeAuthorities.accounts) : null;
  const beforeMint = priorMint ?? baseline.mintAuthorities;
  const afterMint = current.mintAuthorities;
  const mintAuthorityDiff = compareMintAuthorities(beforeMint, afterMint);
  const mintBaseline = afterMint?.status === 'complete' &&
    (beforeMint?.status !== 'complete' || mintAuthorityDiff) ? afterMint : beforeMint;
  return {status: 'compared', baseline: current, beforeSlot, afterSlot, changes, closeAuthorityDiff, mintAuthorityDiff, mintBaseline};
}
