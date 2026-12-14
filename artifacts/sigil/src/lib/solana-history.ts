import { LEGACY_TOKEN_PROGRAM, parseArchivedSolanaReport, type SolanaCluster, type SolanaReport } from './solana-report';

export const HISTORY_KEY = 'sigil.solanaHistory.v1';
export const HISTORY_LIMIT = 20;
export const HISTORY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const HISTORY_MAX_LENGTH = 1024 * 1024;

export type HistoryEntry = {report: SolanaReport; digest: string; digestVersion?: 2 | 3 | 4 | 5};

function tokenSlots(report: SolanaReport) {
  const evidence = report.token2022Authorities;
  return evidence?.status === 'complete' && evidence.accountSlot !== null
    ? [evidence.accountSlot, evidence.mintSlot ?? evidence.accountSlot] as const : null;
}

function tokenNewer(next: SolanaReport, prior: SolanaReport | null) {
  const a = tokenSlots(next);
  const b = prior && tokenSlots(prior);
  return !!a && (!b || (a[0] > b[0] && a[1] > b[1]));
}

export function historySnapshotId(report: SolanaReport, version?: HistoryEntry['digestVersion']) {
  return JSON.stringify([report.wallet, report.cluster, slot(report), version === 5 ? tokenSlots(report) : null]);
}

function slot(report: SolanaReport) {
  const coverage = report.coverage.find(c => c.program === LEGACY_TOKEN_PROGRAM);
  return report.reportVersion === 'solana-manual-v1' && report.commitment === 'finalized' &&
    coverage?.status === 'complete' && Number.isSafeInteger(coverage.slot) ? coverage.slot : null;
}

export function encodeHistory(entries: HistoryEntry[]) {
  return JSON.stringify({version: 1, entries});
}

export function decodeHistory(raw: string, now: number): HistoryEntry[] | null {
  if (raw.length > HISTORY_MAX_LENGTH) return null;
  try {
    const envelope = JSON.parse(raw);
    if (envelope?.version !== 1 || !Array.isArray(envelope.entries) || envelope.entries.length > HISTORY_LIMIT) return null;
    const entries: HistoryEntry[] = [];
    const ids = new Set<string>();
    const legacyIds = new Set<string>();
    for (const entry of envelope.entries) {
      if (typeof entry?.digest !== 'string' || !/^[a-f0-9]{64}$/.test(entry.digest)) return null;
      if (entry.digestVersion !== undefined && ![2, 3, 4, 5].includes(entry.digestVersion)) return null;
      const report = parseArchivedSolanaReport(entry.report, 0, now + 60000);
      if (!report || (entry.digestVersion === 5 ? !tokenSlots(report) : slot(report) === null)) return null;
      if (entry.digestVersion === 3 && !report.closeAuthorities) return null;
      if (entry.digestVersion === 4 && (!report.closeAuthorities || report.mintAuthorities?.status !== 'complete')) return null;
      if (Date.parse(report.generatedAt) < now - HISTORY_TTL_MS) continue;
      const id = historySnapshotId(report, entry.digestVersion);
      if (ids.has(id)) return null;
      ids.add(id);
      if (slot(report) !== null) {
        const legacyId = historySnapshotId(report);
        if (legacyIds.has(legacyId)) return null;
        legacyIds.add(legacyId);
      }
      entries.push({report, digest: entry.digest, digestVersion: entry.digestVersion});
    }
    return entries;
  } catch {
    return null;
  }
}

export function latestHistoryReport(entries: HistoryEntry[], wallet: string, cluster: SolanaCluster) {
  let latest: SolanaReport | null = null;
  for (const {report} of entries) {
    if (report.wallet === wallet && report.cluster === cluster && (slot(report) ?? -1) > (latest ? slot(latest) ?? -1 : -1)) latest = report;
  }
  return latest;
}

export function latestHistoryMint(entries: HistoryEntry[], wallet: string, cluster: SolanaCluster) {
  let latest: SolanaReport['mintAuthorities'];
  for (const {report} of entries) {
    const evidence = report.mintAuthorities;
    if (report.wallet === wallet && report.cluster === cluster && evidence?.status === 'complete' &&
        evidence.slot !== null && evidence.slot > (latest?.slot ?? -1)) latest = evidence;
  }
  return latest;
}

export function latestHistoryToken2022(entries: HistoryEntry[], wallet: string, cluster: SolanaCluster) {
  let latest: SolanaReport | null = null;
  for (const {report, digestVersion} of entries) {
    if (digestVersion === 5 && report.wallet === wallet && report.cluster === cluster && tokenNewer(report, latest)) latest = report;
  }
  return latest;
}

export async function appendHistory(entries: HistoryEntry[], report: SolanaReport, now: number) {
  const nextSlot = slot(report);
  if (Date.parse(report.generatedAt) < now - HISTORY_TTL_MS) return entries;
  const retained = entries.filter(entry => Date.parse(entry.report.generatedAt) >= now - HISTORY_TTL_MS);
  const previous = latestHistoryReport(retained, report.wallet, report.cluster);
  const token = report.token2022Authorities;
  const keepToken = token?.status === 'complete' && tokenNewer(report, latestHistoryToken2022(retained, report.wallet, report.cluster));
  if ((nextSlot !== null && previous && nextSlot <= (slot(previous) ?? -1)) ||
      (!keepToken && nextSlot === null)) return entries;

  const permissions = nextSlot === null ? [] : report.delegates.map(d => [d.account, d.mint, d.delegate, BigInt(d.delegatedRaw).toString(), d.state]);
  permissions.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const authorities = nextSlot === null ? undefined : report.closeAuthorities;
  const mints = report.mintAuthorities?.status === 'complete' ? report.mintAuthorities : undefined;
  const digestVersion = keepToken ? 5 : authorities && mints ? 4 : authorities ? 3 : 2;
  const snapshot: unknown[] = [digestVersion, report.reportVersion, report.wallet, report.cluster, LEGACY_TOKEN_PROGRAM, permissions];
  if (authorities) {
    const accounts = authorities.accounts.map(({account, mint, authority}) => [account, mint, authority] as const);
    accounts.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    snapshot.push([authorities.version, accounts]);
  }
  if (authorities && mints) {
    const rows = mints.mints.map(({mint, mintAuthority, freezeAuthority}) => [mint, mintAuthority, freezeAuthority] as const);
    rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    snapshot.push([mints.version, rows]);
  }
  if (keepToken) {
    const accounts = token.accounts.map(row => [row.account, row.mint, row.closeAuthority, row.state, [...row.extensions].sort()] as const);
    const mintRows = token.mints.map(row => [row.mint, row.mintAuthority, row.freezeAuthority, row.mintCloseAuthority,
      row.permanentDelegate, row.transferHookAuthority, row.transferHookProgram, [...row.extensions].sort()] as const);
    accounts.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    mintRows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    snapshot.push([token.version, accounts, mintRows]);
  }
  const canonical = JSON.stringify(snapshot);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  // Wallet-owner evidence is reserved for fresh incident checks, not local replay.
  const entry: HistoryEntry = {report: {...report, walletOwner: undefined}, digest, digestVersion};
  return [entry, ...retained].slice(0, HISTORY_LIMIT);
}

export function writeHistory(storage: Pick<Storage, 'setItem'>, entries: HistoryEntry[]) {
  try {
    const raw = encodeHistory(entries);
    if (raw.length > HISTORY_MAX_LENGTH) return false;
    storage.setItem(HISTORY_KEY, raw);
    return true;
  } catch {
    return false;
  }
}
