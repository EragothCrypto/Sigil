import { useEffect, useState } from 'react';
import { ScanLine, Wallet } from 'lucide-react';
import { Link } from 'wouter';
import { buildMonitorCommand } from '@/lib/monitor-command';
import { decodeHistory, HISTORY_KEY } from '@/lib/solana-history';
import { WATCHLIST_STORAGE_KEY } from '@/lib/watchlist';
import { readMonitorWatchlist } from '@/lib/monitor-local-evidence';
import { getThreatChecks } from '@/lib/monitor-threat-checks';
import { MonitorThreatChecks } from '@/components/sigil/MonitorThreatChecks';
import { MonitorEvidenceRow } from '@/components/sigil/MonitorEvidenceRow';

function readCommand(now: number) {
  const saved = readMonitorWatchlist();
  let history: NonNullable<ReturnType<typeof decodeHistory>> = [];
  let storageUnavailable = saved.unavailable;
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (raw !== null) {
      const parsed = decodeHistory(raw, now);
      if (!parsed) throw new Error();
      history = parsed;
    }
  } catch { storageUnavailable = true; }
  return {storageUnavailable, now, checks: getThreatChecks(now), ...buildMonitorCommand(saved.entries, history, now)};
}

export default function MonitorCommandPage() {
  const [command, setCommand] = useState(() => readCommand(Date.now()));
  const [filter, setFilter] = useState<'priority' | 'all'>('priority');
  useEffect(() => {
    if (!window.location.hash) window.scrollTo(0, 0);
    const refresh = () => setCommand(readCommand(Date.now()));
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === WATCHLIST_STORAGE_KEY || event.key === HISTORY_KEY) refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refresh);
    const freshness = window.setInterval(refresh, 15000);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', refresh);
      window.clearInterval(freshness);
    };
  }, []);
  useEffect(() => {
    const nextExpiry = Math.min(...command.checks.flatMap(check =>
      check.expiresAt !== null && check.expiresAt > command.now ? [check.expiresAt] : []));
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setCommand(readCommand(Date.now())), Math.max(0, nextExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [command]);
  const visible = filter === 'priority' ? command.actions : command.rows;
  const hasIncidentEvidence = command.checks.some(check => check.rules.some(rule => rule.status === 'exposure_found'));
  const threats = <MonitorThreatChecks checks={command.checks} now={command.now} />;
  return <div className="space-y-7">
    <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
      <div>
        <p className="text-sm text-subtle">Manual checks · This browser</p>
        <h1 className="mt-1 font-display text-3xl font-semibold">Sigil Monitor</h1>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
        <Link href="/scan" className="console-link inline-flex min-h-11 items-center gap-2"><ScanLine className="h-4 w-4" aria-hidden="true" /> Scan transaction</Link>
        <Link href="/solana" className="console-link inline-flex min-h-11 items-center gap-2"><Wallet className="h-4 w-4" aria-hidden="true" /> Check wallet</Link>
      </div>
    </header>
    {hasIncidentEvidence && threats}
    <section aria-labelledby="action-heading">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
        <h2 id="action-heading" className="font-display text-lg font-semibold">Wallet review</h2>
        <Link href="/watchlist" className="console-link inline-flex min-h-11 items-center text-sm">Manage watchlist</Link>
      </div>
      <p className="mb-4 text-sm text-subtle">{command.rows.length} local addresses · {command.actions.length} suggested checks · {command.gaps} coverage gaps</p>
      {command.storageUnavailable && <p role="status" className="mb-3 text-sm text-amber-200">Some local evidence could not be read.</p>}
      {command.rows.length > 0 && <div aria-label="Wallet view" role="group" className="flex flex-wrap gap-1 border-b border-border">
        {([['priority', 'Suggested checks'], ['all', 'All addresses']] as const).map(([key, label]) =>
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
            className={`min-h-11 border-b-2 px-3 text-sm ${filter === key ? 'border-primary-text bg-secondary' : 'border-transparent text-subtle hover:bg-card'}`}>{label}</button>)}
      </div>}
      {visible.length ? <ul className="divide-y divide-border">{visible.map(row => <MonitorEvidenceRow key={row.key} row={row} />)}</ul> :
        <p className="py-4 text-sm text-subtle">{command.rows.length ? 'No suggested checks from the saved evidence. Coverage may still be limited.' :
          command.storageUnavailable ? 'No readable local addresses. Review the saved watchlist or run a manual check.' :
            'No addresses in the saved watchlist or local Solana history.'}</p>}
    </section>
    {!hasIncidentEvidence && threats}
    <nav aria-label="Investigation tools" className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border pt-3 text-sm">
      <Link href="/monitor" className="console-link inline-flex min-h-11 items-center">EVM wallet hygiene</Link>
      <Link href="/solana?view=history" className="console-link inline-flex min-h-11 items-center">Solana scan history</Link>
      <Link href="/history" className="console-link inline-flex min-h-11 items-center">Historical cases</Link>
    </nav>
  </div>;
}
