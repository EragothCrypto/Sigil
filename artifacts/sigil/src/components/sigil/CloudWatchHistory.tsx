import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { z } from 'zod';
import { cloudRequest, CloudRequestError } from '@/lib/cloud-settings';

const timestamp = z.string().datetime({offset: true});
const integer = z.string().regex(/^\d{1,19}$/);
const rule = z.object({cluster: z.enum(['devnet', 'mainnet-beta']), ruleId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  revision: integer, version: integer});
const status = z.enum(['matched', 'not_observed', 'retracted']);
const response = z.object({watchId: z.string().uuid(), snapshot: z.object({capturedAt: timestamp,
  legacySlot: integer, token2022Slot: integer, fresh: z.boolean()}).nullable(),
  current: z.array(z.discriminatedUnion('state', [rule.extend({state: z.literal('evaluated'), status}),
    rule.extend({state: z.literal('needs_recheck'), status: z.null()})])).max(20),
  history: z.array(rule.extend({status, evaluatedAt: timestamp})).max(20),
  currentTruncated: z.boolean(), historyTruncated: z.boolean()});
const label = {matched: 'Rule matched', not_observed: 'No match observed for this rule', retracted: 'Rule retracted (not an on-chain revocation)'};

export function CloudWatchHistory({watchId, watchLabel, csrf}: {watchId: string; watchLabel: string; csrf: string}) {
  const [open, setOpen] = useState(false);
  return <div className="mt-2 space-y-2">
    <button type="button" className="min-h-11 text-sm font-semibold underline underline-offset-4"
      aria-label={`${open ? 'Hide' : 'Show'} monitoring history for ${watchLabel}`} aria-expanded={open}
      aria-controls={`monitor-history-${watchId}`} onClick={() => setOpen(value => !value)}>
      {open ? 'Hide monitoring history' : 'Show monitoring history'}
    </button>
    <div id={`monitor-history-${watchId}`} hidden={!open}>{open && <><History watchId={watchId} /><Archive watchId={watchId} csrf={csrf} /></>}</div>
  </div>;
}

type Section = 'snapshots' | 'correlations';
const archivePage = z.object({version: z.literal('cloud-monitor-export-v1'), watchId: z.string().uuid(),
  section: z.enum(['snapshots', 'correlations']), items: z.array(z.unknown()).max(5), nextCursor: z.union([
    z.object({fence: integer}), z.object({cluster: z.enum(['devnet','mainnet-beta']), ruleId: z.string().max(64), version: integer}),
  ]).nullable()});

function Archive({watchId, csrf}: {watchId: string; csrf: string}) {
  const [next, setNext] = useState<{section: Section; cursor: NonNullable<z.infer<typeof archivePage>['nextCursor']>; page: number} | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function download(section: Section, continuation = false) {
    if (active.current) return;
    const cursor = continuation ? next?.cursor : null;
    const page = continuation ? next?.page ?? 1 : 1;
    const operation = new AbortController();
    active.current = operation;
    setBusy(true);
    setMessage('');
    try {
      const reply = await cloudRequest('/monitoring/watches', {watchId, monitoringExport: true, method: 'POST', csrf,
        body: {section, cursor}, signal: operation.signal});
      if (!reply.headers.get('Content-Disposition')?.startsWith('attachment;')) throw new Error('invalid_monitoring_export');
      const body = await reply.text();
      const data = archivePage.parse(JSON.parse(body));
      if (data.watchId !== watchId || data.section !== section) throw new Error('invalid_monitoring_export');
      if (operation.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([body], {type: 'application/json'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = `sigil-monitor-${section}-${page}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNext(data.nextCursor ? {section, cursor: data.nextCursor, page: page + 1} : null);
      setMessage(data.nextCursor ? 'Page downloaded. More records are available.' : 'Download complete. No more retained records in this section.');
    } catch (error) {
      if (!operation.signal.aborted) setMessage(error instanceof CloudRequestError && error.code === 'cloud_recent_auth_required'
        ? 'Sign in again before exporting monitoring evidence.' : 'Monitoring export unavailable.');
    } finally {
      active.current = null;
      if (!operation.signal.aborted) setBusy(false);
    }
  }

  const style = 'inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm font-semibold hover:bg-secondary disabled:opacity-50';
  return <div className="mt-3 space-y-2 border-t border-border pt-3">
    <div className="flex flex-wrap gap-2">
      <button className={style} type="button" disabled={busy} onClick={() => void download('snapshots')}><Download size={16} aria-hidden /> Snapshots</button>
      <button className={style} type="button" disabled={busy} onClick={() => void download('correlations')}><Download size={16} aria-hidden /> Rule evaluations</button>
      {next && <button className={style} type="button" disabled={busy} onClick={() => void download(next.section, true)}><Download size={16} aria-hidden /> Next {next.section} page</button>}
    </div>
    <p role="status" className="text-xs text-subtle">{busy ? 'Preparing download...' : message}</p>
  </div>;
}

function History({watchId}: {watchId: string}) {
  const [view, setView] = useState<z.infer<typeof response> | 'unavailable' | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const result = response.parse(await (await cloudRequest('/monitoring/watches', {watchId, signal: controller.signal})).json());
        if (result.watchId !== watchId) throw new Error('watch_mismatch');
        if (!controller.signal.aborted) setView(result);
      } catch { if (!controller.signal.aborted) setView('unavailable'); }
    })();
    return () => controller.abort();
  }, [watchId]);
  if (view === null) return <p role="status" className="text-sm text-subtle">Loading monitoring history.</p>;
  if (view === 'unavailable') return <p role="status" className="text-sm text-subtle">Monitoring history unavailable.</p>;
  const key = (entry: z.infer<typeof rule>) => `${entry.cluster}:${entry.ruleId}:${entry.version}`;
  return <div className="min-w-0 space-y-3 border-l border-border pl-3 text-sm">
    <p className="text-subtle">Synthetic pilot evidence, not live findings. Empty results do not establish no exposure.</p>
    {view.snapshot ? <p className="text-subtle">{view.snapshot.fresh ? 'Comparable snapshot' : 'Outdated snapshot'}: <time dateTime={view.snapshot.capturedAt}>
      {new Date(view.snapshot.capturedAt).toLocaleString()}</time>. Legacy SPL slot {view.snapshot.legacySlot}; Token-2022 slot {view.snapshot.token2022Slot}.</p>
      : <p className="text-subtle">No comparable snapshot recorded.</p>}
    <section><h3 className="font-semibold">Latest rule evaluations</h3>
      {view.current.length ? <ul className="space-y-1">{view.current.map(entry => <li key={key(entry)} className="break-words">
        {entry.state === 'needs_recheck' ? 'Needs recheck' : label[entry.status]}: {entry.ruleId} (revision {entry.revision})
      </li>)}</ul> : <p className="text-subtle">No rule evaluations recorded.</p>}
      {view.currentTruncated && <p>Additional evaluations not shown.</p>}
    </section>
    <section><h3 className="font-semibold">Past observations</h3>
      {view.history.length ? <ol className="space-y-1">{view.history.map(entry => <li key={key(entry)} className="break-words">
        <time dateTime={entry.evaluatedAt}>{new Date(entry.evaluatedAt).toLocaleString()}</time>: {label[entry.status]} for {entry.ruleId} (revision {entry.revision})
      </li>)}</ol> : <p className="text-subtle">No observations recorded.</p>}
      {view.historyTruncated && <p>Older observations not shown.</p>}
    </section>
  </div>;
}
