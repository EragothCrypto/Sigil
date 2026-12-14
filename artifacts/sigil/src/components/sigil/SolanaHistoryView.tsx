import { useState, type ChangeEvent } from 'react';
import { compareSolanaScan, compareToken2022Scan } from '@/lib/solana-comparison';
import { decodeHistory, encodeHistory, HISTORY_MAX_LENGTH, HISTORY_TTL_MS, historySnapshotId, latestHistoryMint, latestHistoryToken2022, type HistoryEntry } from '@/lib/solana-history';
import type { SolanaCluster } from '@/lib/solana-report';

function Timeline({entries}: {entries: HistoryEntry[]}) {
  return entries.length ? <ol className="divide-y divide-border">
    {entries.map(({report, digest, digestVersion}, index) => {
      const newer = entries.slice(index + 1);
      const previous = newer.find(e => e.report.wallet === report.wallet && e.report.cluster === report.cluster && e.report.coverage[0].status === 'complete');
      const result = compareSolanaScan(previous?.report ?? null, report, latestHistoryMint(newer, report.wallet, report.cluster));
      const token = digestVersion === 5 ? compareToken2022Scan(latestHistoryToken2022(newer, report.wallet, report.cluster), report) : null;
      return <li key={historySnapshotId(report, digestVersion)} className="space-y-1 py-2">
        <p className="break-all font-mono text-xs">{report.wallet}</p>
        <p>{report.cluster} · Legacy SPL slot {report.coverage[0].slot ?? 'not established'}</p>
        <time dateTime={report.generatedAt} className="text-subtle">{new Date(report.generatedAt).toLocaleString()}</time>
        <p>{result.status === 'compared' ? `${result.changes.length} permission changes from slot ${result.beforeSlot}` :
          result.status === 'baseline' ? 'First retained snapshot' : 'Comparison unavailable'}</p>
        {result.status === 'compared' && result.closeAuthorityDiff && <p>
          {result.closeAuthorityDiff.changes.length} close authority changes on comparable accounts
        </p>}
        {result.status === 'compared' && result.mintAuthorityDiff && <p>
          {result.mintAuthorityDiff.changes.length} issuer authority changes from mint slot {result.mintAuthorityDiff.beforeSlot}
        </p>}
        {token?.status === 'compared' && <p>{token.changes.length} Token-2022 configuration changes on {token.compared} comparable records
          {token.unmatched > 0 && ` · ${token.unmatched} unmatched`}</p>}
        <details data-evidence>
          <summary className="console-link min-h-8 py-1">Snapshot evidence</summary>
          <p className="break-all font-mono text-xs text-subtle">Digest v{digestVersion ?? 1} · {digest}</p>
          {token?.status === 'compared' && token.changes.map(change => <p key={`${change.address}:${change.role}`} className="break-all">
            {change.role} {change.address}: {change.before ?? 'none recorded'} to {change.after ?? 'none recorded'}
          </p>)}
          {result.status === 'compared' && result.closeAuthorityDiff?.changes.map(change => <p key={change.account} className="break-all">
            Close authority {change.account}: {change.before ?? 'owner default'} to {change.after ?? 'owner default'}
          </p>)}
          {result.status === 'compared' && result.mintAuthorityDiff?.changes.map(change => <p key={`${change.mint}:${change.role}`} className="break-all">
            {change.role === 'mintAuthority' ? 'Mint authority' : 'Freeze authority'} {change.mint}: {change.before ?? 'none recorded'} to {change.after ?? 'none recorded'}
          </p>)}
          {result.status === 'compared' && result.changes.length > 0 && <ul className="mt-1 space-y-1">
            {result.changes.map(change => <li key={change.account} className="break-all">
              {change.kind.replaceAll('_', ' ')} · {change.account}
              {change.before && <> · Previous raw allowance {change.before.delegatedRaw}</>}
              {change.after && <> · Latest raw allowance {change.after.delegatedRaw}</>}
              {change.before && change.after && change.before.state !== change.after.state &&
                <> · Account state {change.before.state} to {change.after.state}</>}
            </li>)}
          </ul>}
        </details>
      </li>;
    })}
  </ol> : <p className="text-subtle">No retained snapshots.</p>;
}

export function SolanaHistoryView({entries, enabled, busy, message, onToggle, onClear, initiallyOpen, scope}: {
  entries: HistoryEntry[];
  enabled: boolean;
  busy: boolean;
  message: string;
  onToggle: (enabled: boolean) => void;
  onClear: () => void;
  initiallyOpen?: boolean;
  scope?: {wallet: string; cluster: SolanaCluster};
}) {
  const [imported, setImported] = useState<HistoryEntry[] | null>(null);
  const [importMessage, setImportMessage] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const retained = entries.filter(e => Date.parse(e.report.generatedAt) >= Date.now() - HISTORY_TTL_MS);
  const visible = scope && !showAll
    ? retained.filter(({report}) => report.wallet === scope.wallet && report.cluster === scope.cluster)
    : retained;

  function exportHistory() {
    const url = URL.createObjectURL(new Blob([encodeHistory(retained)], {type: 'application/json'}));
    const download = document.createElement('a');
    download.href = url;
    download.download = 'sigil-solana-history.json';
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importHistory(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImported(null);
    try {
      const history = file.size <= HISTORY_MAX_LENGTH ? decodeHistory(await file.text(), Date.now()) : null;
      if (!history) throw new Error('invalid archive');
      setImported(history);
      setImportMessage('');
    } catch {
      setImportMessage('Could not read a supported history archive.');
    }
  }

  return <details open={initiallyOpen} data-evidence className="border-y border-border py-3 text-sm">
    <summary className="console-link min-h-11 py-2 font-semibold">Local scan history</summary>
    <div className="space-y-3 pb-2">
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={enabled} disabled={busy} onChange={e => onToggle(e.target.checked)} />
        Keep scan history in this browser
      </label>
      <p className="text-subtle">Up to 20 finalized legacy SPL snapshots for seven days. Other users of this browser profile and scripts on this site can access saved addresses and permissions. Turning history off clears saved snapshots.</p>
      {message && <p role="status">{message}</p>}
      {scope && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p>{showAll ? 'All saved snapshots' : <>Saved snapshots for {scope.cluster} · <span className="break-all font-mono">{scope.wallet}</span></>}</p>
        <button type="button" className="console-link min-h-11" onClick={() => setShowAll(value => !value)}>
          {showAll ? 'Show this wallet only' : 'Show all saved snapshots'}
        </button>
      </div>}
      <Timeline entries={visible} />
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="console-link min-h-11" disabled={!retained.length || busy} onClick={exportHistory}>{scope ? 'Export all saved history' : 'Export history'}</button>
        <button type="button" className="console-link min-h-11" disabled={(!enabled && !retained.length) || busy} onClick={() => setConfirmClear(true)}>Clear saved history</button>
      </div>
      {confirmClear && <div className="flex flex-wrap items-center gap-3">
        <p>Clear saved Solana snapshots from this browser?</p>
        <button type="button" className="console-button min-h-11" disabled={busy} onClick={() => {onClear(); setConfirmClear(false);}}>Clear snapshots</button>
        <button type="button" className="console-link min-h-11" onClick={() => setConfirmClear(false)}>Cancel</button>
      </div>}
      <label className="block">
        <span className="block font-medium">Open history archive</span>
        <input type="file" accept=".json,application/json" onChange={importHistory} className="mt-2 block w-full text-sm" />
      </label>
      {importMessage && <p role="alert">{importMessage}</p>}
      {imported && <section className="space-y-2">
        <h3 className="font-semibold">Imported archive</h3>
        <p className="text-subtle">Unverified file contents. These snapshots cannot establish a live comparison baseline.</p>
        <button type="button" className="console-link min-h-11" onClick={() => setImported(null)}>Close archive</button>
        <Timeline entries={imported} />
      </section>}
    </div>
  </details>;
}
