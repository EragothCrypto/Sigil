import type { HistoryEntry } from './solana-history';
import type { WatchlistEntry } from './watchlist';

export type MonitorState = 'review' | 'stale' | 'unavailable' | 'unchecked' | 'partial' | 'checked';
export type MonitorRow = {
  key: string;
  label: string;
  address: string;
  network: string;
  source: 'EVM watchlist' | 'Solana history';
  state: MonitorState;
  checkedAt: string | null;
  reason: string;
  href: string;
  historyHref?: string;
  action: string;
  priority: number;
  coverageGap: boolean;
};

const EVM_FRESHNESS_MS = 24 * 60 * 60 * 1000;
const SOLANA_FRESHNESS_MS = 120000;
const networkNames: Record<WatchlistEntry['network'], string> = {
  mainnet: 'Ethereum', polygon: 'Polygon', arbitrum: 'Arbitrum', optimism: 'Optimism', base: 'Base', bsc: 'BNB Chain', sepolia: 'Sepolia',
};

function observedTime(value: string | undefined, now: number) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time <= now ? time : null;
}

function evmRow(entry: WatchlistEntry, now: number): MonitorRow {
  const checked = observedTime(entry.lastCheckedAt, now);
  const summary = entry.approvalSummary;
  const row: MonitorRow = {
    key: `evm:${entry.id}`, label: entry.label, address: entry.address, network: networkNames[entry.network],
    source: 'EVM watchlist', state: 'unchecked', checkedAt: checked === null ? null : entry.lastCheckedAt!,
    reason: 'No validated check time is saved for this address.', priority: 3, coverageGap: true,
    href: `/approvals?${new URLSearchParams({address: entry.address, network: entry.network})}`, action: 'Check approval events',
  };
  if (entry.coverageStatus === 'unavailable' || entry.status === 'unavailable') {
    return {...row, state: 'unavailable', reason: 'The last approval-event check could not establish coverage.', priority: 2};
  }
  if (checked === null || entry.status === 'unchecked' || entry.coverageStatus !== 'limited' || !summary) return row;
  if (now - checked > EVM_FRESHNESS_MS) {
    return {...row, state: 'stale', reason: 'Saved approval-event evidence is more than 24 hours old.', priority: 2};
  }
  if (summary.critical || summary.high || summary.unlimited || summary.totalActive) {
    return {...row, state: 'review', priority: summary.critical || summary.high ? 0 : 1,
      reason: `${summary.totalActive} approval-event candidates in the saved check. Current allowances are not established.`,
      action: 'Review approval events'};
  }
  return {...row, state: 'partial', priority: 5,
    reason: 'No candidates in the covered approval events. Current allowances were not checked.'};
}

function solanaRow(report: HistoryEntry['report'], now: number): MonitorRow {
  const time = observedTime(report.generatedAt, now);
  const row: MonitorRow = {
    key: `solana:${report.cluster}:${report.wallet}`, label: 'Solana wallet', address: report.wallet,
    network: report.cluster === 'mainnet-beta' ? 'Mainnet' : 'Devnet', source: 'Solana history',
    state: 'partial', checkedAt: time === null ? null : report.generatedAt, priority: 4, coverageGap: true,
    reason: 'The saved snapshot has incomplete permission coverage.',
    href: `/solana?${new URLSearchParams({wallet: report.wallet, cluster: report.cluster})}`, action: 'Check wallet permissions',
    historyHref: `/solana?${new URLSearchParams({wallet: report.wallet, cluster: report.cluster, view: 'history'})}`,
  };
  if (report.status === 'unavailable') return {...row, state: 'unavailable', priority: 2, reason: 'Permission coverage was unavailable.'};
  if (time === null) return {...row, state: 'unchecked', priority: 3, reason: 'No validated check time is saved for this wallet.'};
  if (now - time > SOLANA_FRESHNESS_MS) return {...row, state: 'stale', priority: 2, reason: 'The saved wallet snapshot needs a fresh check.'};
  if (report.delegates.length) return {...row, state: 'review', priority: 1, reason: 'The snapshot recorded a delegate. Review its scope and evidence.'};
  if (report.status === 'no_delegates_found') return {...row, state: 'checked', priority: 6, coverageGap: false,
    reason: 'No delegates found within the checked legacy SPL scope.'};
  return row;
}

export function buildMonitorCommand(entries: WatchlistEntry[], history: HistoryEntry[], now: number) {
  const recent = new Map<string, HistoryEntry['report']>();
  for (const {report} of history) {
    const key = `${report.cluster}:${report.wallet}`;
    const previous = recent.get(key);
    if (!previous || Date.parse(report.generatedAt) > Date.parse(previous.generatedAt)) recent.set(key, report);
  }
  const rows = [...entries.map(entry => evmRow(entry, now)), ...[...recent.values()].map(report => solanaRow(report, now))];
  rows.sort((a, b) => a.priority - b.priority || a.label.localeCompare(b.label));
  return {
    rows,
    actions: rows.filter(row => row.priority < 4),
    gaps: rows.filter(row => row.coverageGap).length,
  };
}
