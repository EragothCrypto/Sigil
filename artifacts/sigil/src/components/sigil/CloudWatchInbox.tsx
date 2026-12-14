import { useEffect, useRef, useState } from 'react';
import { Check, Download, Inbox } from 'lucide-react';
import { z } from 'zod';
import { cloudRequest, CloudRequestError } from '@/lib/cloud-settings';

const kinds = {
  match_observed: 'Rule match observed', match_changed: 'Observed match changed',
  match_no_longer_observed: 'Match no longer observed', attribution_corrected: 'Attribution corrected', rule_retracted: 'Rule retracted',
} as const;
const states = {current: 'Current observation', historical: 'Historical observation', needs_recheck: 'Needs a fresh check'};
const rehearsalReasons = {
  unknown: 'Outcome unknown. No automatic retry.', permanent: 'Rejected. No automatic retry.',
  retry_limit: 'Retry limit reached.', expired: 'Retry window expired.',
} as const;
const rehearsalFailures = z.array(z.object({phase: z.enum(['initial', 'reminder']),
  reason: z.enum(['permanent', 'unknown', 'retry_limit', 'expired'])})).max(2).optional().catch(undefined);
const timestamp = z.string().datetime({offset: true});
const itemKey = z.object({cluster: z.literal('devnet'), ruleId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  version: z.string().regex(/^[1-9][0-9]{0,18}$/)});
const archive = z.object({version: z.literal('cloud-inbox-export-v1'), watchId: z.string().uuid(),
  optedInAt: timestamp.nullable(), items: z.array(z.unknown()).max(20), nextCursor: itemKey.nullable()});
const inboxResponse = z.object({optedIn: z.boolean(), truncated: z.boolean(), items: z.array(z.object({
  cluster: z.literal('devnet'), ruleId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), version: z.string().regex(/^[1-9][0-9]{0,18}$/),
  kind: z.enum(['match_observed', 'match_changed', 'match_no_longer_observed', 'attribution_corrected', 'rule_retracted']),
  state: z.enum(['current', 'historical', 'needs_recheck']), observedAt: timestamp, acknowledgedAt: timestamp.nullable(),
  rehearsalFailures,
})).max(20)});
type Props = {watchId: string; watchLabel: string; csrf: string};
type Notice = z.infer<typeof inboxResponse>['items'][number];
const action = 'inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm font-semibold hover:bg-secondary disabled:opacity-50';

function groupNotices(items: Notice[]) {
  const groups = new Map<string, Notice[]>();
  // The API returns notices newest first, including version ordering on ties.
  for (const item of items) {
    const key = `${item.cluster}:${item.ruleId}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

export function CloudWatchInbox(props: Props) {
  const [open, setOpen] = useState(false);
  const id = `private-inbox-${props.watchId}`;
  const verb = open ? 'Hide' : 'Show';
  return <div className="mt-1">
    <button type="button" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold underline underline-offset-4"
      aria-label={`${verb} private inbox for ${props.watchLabel}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <Inbox size={16} aria-hidden />{verb} private inbox
    </button>
    <div id={id} hidden={!open}>{open && <WatchInbox {...props} />}</div>
  </div>;
}

function WatchInbox({watchId, watchLabel, csrf}: Props) {
  const [data, setData] = useState<z.infer<typeof inboxResponse> | null>(null);
  const [message, setMessage] = useState('Loading private inbox.');
  const [busy, setBusy] = useState(false);
  const [nextPage, setNextPage] = useState<{cursor: z.infer<typeof itemKey>; number: number} | null>(null);
  const active = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  async function read(signal: AbortSignal) {
    const res = await cloudRequest('/monitoring/watches', {watchId, inbox: 'watch', signal});
    return inboxResponse.parse(await res.json());
  }
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal).then(result => {
      if (!controller.signal.aborted) {setData(result); setMessage('');}
    }).catch(() => {if (!controller.signal.aborted) setMessage('Private inbox unavailable.');});
    return () => {controller.abort(); active.current?.abort();};
  }, [watchId]);

  async function change(input: {optIn: boolean} | {cluster: 'devnet'; ruleId: string; version: string}) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const preference = 'optIn' in input;
      await cloudRequest('/monitoring/watches', {watchId, inbox: preference ? 'watch' : 'ack', method: preference ? 'PATCH' : 'POST',
        csrf, body: input, signal: controller.signal});
      if (controller.signal.aborted) return;
      if (preference) setNextPage(null);
      setData(null);
      const result = await read(controller.signal);
      if (controller.signal.aborted) return;
      setData(result);
      setMessage(preference ? (input.optIn ? 'Inbox enabled for this watch.' : 'Inbox disabled. Stored notices removed.') : 'Marked as read.');
      heading.current?.focus();
    } catch {
      if (!controller.signal.aborted) {setData(null); setMessage('Private inbox unavailable. Close and reopen to check its state.');}
    } finally {active.current = null; if (!controller.signal.aborted) setBusy(false);}
  }

  async function download(continueArchive = false) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    const page = continueArchive ? nextPage?.number ?? 1 : 1;
    try {
      const response = await cloudRequest('/monitoring/watches', {watchId, inbox: 'export', method: 'POST', csrf,
        body: {cursor: continueArchive ? nextPage?.cursor ?? null : null}, signal: controller.signal});
      const raw = await response.text();
      const result = archive.parse(JSON.parse(raw));
      if (result.watchId !== watchId || !response.headers.get('Content-Disposition')?.startsWith('attachment;')) throw new Error('invalid_inbox_export');
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([raw], {type: 'application/json'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = `sigil-inbox-${page}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNextPage(result.nextCursor ? {cursor: result.nextCursor, number: page + 1} : null);
      setMessage(result.nextCursor ? 'Inbox page downloaded. More records are available.' : 'Inbox export downloaded.');
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof CloudRequestError && error.code === 'cloud_recent_auth_required'
        ? 'Sign in again before exporting the inbox.' : 'Inbox export unavailable.');
    } finally {active.current = null; if (!controller.signal.aborted) setBusy(false);}
  }

  function renderNotice(item: Notice) {
    return <div className="space-y-1 py-2">
      <p className="font-semibold">{kinds[item.kind]}</p>
      <p className="break-words text-xs text-subtle">Version {item.version} · <time dateTime={item.observedAt}>{new Date(item.observedAt).toLocaleString()}</time></p>
      <p className={item.state === 'needs_recheck' ? 'text-warning' : 'text-subtle'}>{states[item.state]}</p>
      {item.rehearsalFailures?.length ? <ul className="space-y-1 text-xs text-warning">
        {item.rehearsalFailures.map(({phase, reason}) => <li key={phase}>
          {phase === 'initial' ? 'Simulated delivery' : 'Simulated reminder'}: {rehearsalReasons[reason]}
        </li>)}
      </ul> : null}
      {item.acknowledgedAt ? <p className="text-xs text-subtle">Read</p> : <button type="button" className={action} disabled={busy}
        aria-label={`Mark as read for ${item.ruleId}, version ${item.version}`} onClick={() => void change({cluster: item.cluster, ruleId: item.ruleId, version: item.version})}>
        <Check size={16} aria-hidden /> Mark as read
      </button>}
    </div>;
  }

  return <section className="min-w-0 space-y-3 border-l border-border pl-3 text-sm" aria-label={`Private inbox for ${watchLabel}`} aria-busy={busy}>
    <h3 className="font-semibold" ref={heading} tabIndex={-1}>Private inbox</h3>
    <p className="text-xs text-subtle">Synthetic pilot only. Nothing is sent outside Sigil.</p>
    <p role="status" className="text-xs text-subtle">{message}</p>
    {data && <>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={action} disabled={busy} onClick={() => void change({optIn: !data.optedIn})}>
          {data.optedIn ? 'Turn off inbox' : 'Enable inbox'}
        </button>
        {data.optedIn && <button type="button" className={action} disabled={busy} onClick={() => void download()}><Download size={16} aria-hidden /> Export inbox</button>}
        {data.optedIn && nextPage && <button type="button" className={action} disabled={busy} onClick={() => void download(true)}><Download size={16} aria-hidden /> Next inbox page</button>}
      </div>
      {data.optedIn && <p className="text-xs text-subtle">Turning off deletes this watch's stored notices.</p>}
      {data.optedIn && (data.items.length ? <ul className="divide-y divide-border">
        {groupNotices(data.items).map(([latest, ...earlier]) => <li className="py-2" key={`${latest.cluster}:${latest.ruleId}`}>
          <h4 className="break-words text-xs font-semibold text-subtle">{latest.ruleId}</h4>
          {renderNotice(latest)}
          {earlier.length > 0 && <details className="border-l border-border pl-3">
            <summary className="flex-none cursor-pointer py-2 text-xs font-semibold text-subtle">
              {earlier.length} earlier {earlier.length === 1 ? 'notice' : 'notices'}
            </summary>
            <ul className="divide-y divide-border">{earlier.map(item => <li key={item.version}>{renderNotice(item)}</li>)}</ul>
          </details>}
        </li>)}
      </ul> : <p className="text-subtle">No private notices recorded.</p>)}
      {data.truncated && <p className="text-xs text-subtle">Showing the latest 20 notices.</p>}
    </>}
  </section>;
}
