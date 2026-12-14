import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { buildMonitorCommand } from '@/lib/monitor-command';
import { readMonitorWatchlist } from '@/lib/monitor-local-evidence';
import { WATCHLIST_STORAGE_KEY } from '@/lib/watchlist';
import { MonitorEvidenceRow } from './MonitorEvidenceRow';

function readView() {
  const saved = readMonitorWatchlist();
  return {...buildMonitorCommand(saved.entries, [], Date.now()), unavailable: saved.unavailable};
}

export function EvmHygieneView() {
  const [view, setView] = useState(readView);
  useEffect(() => {
    if (!window.location.hash) window.scrollTo(0, 0);
    const refresh = () => setView(readView());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === WATCHLIST_STORAGE_KEY) refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 15000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return <div className="space-y-6">
    <header className="border-b border-border pb-5">
      <p className="text-sm text-subtle">Manual checks · This browser</p>
      <h1 className="mt-1 font-display text-3xl font-semibold">EVM wallet hygiene</h1>
      <p className="mt-3 text-sm text-subtle">Saved approval events do not establish current allowances.</p>
      <nav aria-label="EVM investigation" className="mt-2 flex flex-wrap gap-x-5 text-sm">
        <Link href="/watchlist" className="console-link inline-flex min-h-11 items-center">Manage and refresh watchlist</Link>
        <Link href="/approvals" className="console-link inline-flex min-h-11 items-center">Check another address</Link>
      </nav>
    </header>
    <section aria-labelledby="hygiene-saved-heading">
      <h2 id="hygiene-saved-heading" className="font-display text-lg font-semibold">Saved event evidence</h2>
      <p className="mt-1 text-sm text-subtle">{view.rows.length} saved addresses · {view.actions.length} suggested checks</p>
      {view.unavailable && <p role="status" className="mt-3 text-sm text-amber-200">Some local evidence could not be read.</p>}
      {view.rows.length ? <ul className="mt-3 divide-y divide-border border-t border-border">
        {view.rows.map(row => <MonitorEvidenceRow key={row.key} row={row} />)}
      </ul> : <p className="mt-4 text-sm text-subtle">{view.unavailable ? 'No readable addresses.' : 'No addresses in the saved watchlist.'}</p>}
    </section>
  </div>;
}
