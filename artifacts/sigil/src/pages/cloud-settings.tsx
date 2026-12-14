import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { Download, LogOut, Plus } from 'lucide-react';
import { z } from 'zod';
import { CloudWatchHistory } from '@/components/sigil/CloudWatchHistory';
import { CloudWatchInbox } from '@/components/sigil/CloudWatchInbox';
import { CloudDfxPosition } from '@/components/sigil/CloudDfxPosition';
import { CloudEvmPermissions } from '@/components/sigil/CloudEvmPermissions';
import { CloudLocalLimits } from '@/components/sigil/CloudLocalLimits';
import {
  CLOUD_CHAINS, CLOUD_CONSENT_VERSION, CLOUD_SELECTION_LIMIT, CloudRequestError,
  cloudImport, cloudRequest, selectedCloudImport,
} from '@/lib/cloud-settings';
import { importWatchlistEntries, WATCHLIST_STORAGE_KEY, type WatchlistEntry } from '@/lib/watchlist';

const sessionSchema = z.object({csrfToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/), expiresAt: z.number().int(), consentVersion: z.string()});
const watchSchema = z.object({
  id: z.string().uuid(), chain: z.string().max(40), address: z.string().max(44), label: z.string().min(1).max(80),
  consentVersion: z.string().max(64), consentedAt: z.string().max(32),
});
const watchListSchema = z.object({watches: z.array(watchSchema).max(100)});
const watchOrderSchema = z.enum(['recent', 'label']);
const preferencesResponse = z.object({preferences: z.object({watchOrder: watchOrderSchema})});
const monitoringResponse = z.object({mode: z.enum(['paused', 'synthetic_pilot']), privateInbox: z.boolean().optional(),
  localEntitlements: z.literal('local-entitlements-v1').optional(),
  protocolExposure: z.literal('drift-dfx').optional(), evmPermissions:z.literal('local_staging_v1').optional(), health: z.object({
  worker: z.enum(['paused', 'not_seen', 'stale', 'recent_tick']),
  sources: z.array(z.object({cluster: z.enum(['devnet','mainnet-beta']),
    state: z.enum(['paused','not_seen','stale','degraded','recent'])})).max(2),
}).nullable().optional(), watches: z.array(z.object({
  watchId: z.string().uuid(), state: z.enum(['unsupported', 'paused', 'pending', 'stale', 'degraded', 'current']),
  lastSuccessAt: z.string().datetime().nullable(), nextDueAt: z.string().datetime().nullable(),
})).max(100)});
const watchStatusCopy = {
  unsupported: 'Not supported by this pilot', paused: 'Monitoring paused', pending: 'No comparable scan yet',
  stale: 'Last comparable scan is out of date', degraded: 'Check delayed or failed', current: 'Comparable scan recorded',
};
const workerHealthCopy = {paused: 'Paused', not_seen: 'No tick recorded', stale: 'Last tick is out of date', recent_tick: 'Recent tick recorded'};
const sourceHealthCopy = {paused: 'Paused', not_seen: 'No verified read recorded', stale: 'Finalized progress not recent',
  degraded: 'Read degraded', recent: 'Recent finalized progress recorded'};
type View = {state: 'loading' | 'signed-out' | 'unavailable'}
  | {state: 'ready'; session: z.infer<typeof sessionSchema>; watches: z.infer<typeof watchSchema>[];
    watchOrder: z.infer<typeof watchOrderSchema>; monitoring: z.infer<typeof monitoringResponse> | null};
const input = 'min-h-11 w-full rounded-md border border-border bg-input px-3 text-sm';
const section = 'space-y-4 border-t border-border pt-5';
const button = 'inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm font-semibold hover:bg-secondary disabled:opacity-50';
const consentText = 'Store these public addresses, networks and labels in my Sigil cloud account.';

function localWatches(): WatchlistEntry[] {
  try { return importWatchlistEntries(JSON.parse(window.localStorage.getItem(WATCHLIST_STORAGE_KEY) ?? '[]')); }
  catch { return []; }
}

export default function CloudSettingsPage() {
  const [view, setView] = useState<View>({state: 'loading'});
  const [reload, setReload] = useState(0);
  const [entries] = useState(localWatches);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [importConsent, setImportConsent] = useState(false);
  const [eraseConfirmed, setEraseConfirmed] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  const resetSelection = () => { setSelection(new Set()); setImportConsent(false); };

  useEffect(() => {
    const load = new AbortController();
    const options = {signal: load.signal};
    void (async () => {
      try {
        const session = sessionSchema.parse(await (await cloudRequest('/session', options)).json());
        const [watchResponse, preferenceResponse, monitoring] = await Promise.all([
          cloudRequest('/watches', options), cloudRequest('/preferences', options),
          cloudRequest('/monitoring', options).then(async response => monitoringResponse.parse(await response.json())).catch(() => null),
        ]);
        const {watches} = watchListSchema.parse(await watchResponse.json());
        const {preferences} = preferencesResponse.parse(await preferenceResponse.json());
        if (!load.signal.aborted) setView({state: 'ready', session, watches, watchOrder: preferences.watchOrder, monitoring});
      } catch (cause) {
        if (!load.signal.aborted) setView({state: cause instanceof CloudRequestError && cause.status === 401 ? 'signed-out' : 'unavailable'});
      }
    })();
    const onRestore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener('pageshow', onRestore);
    return () => { window.removeEventListener('pageshow', onRestore); load.abort(); operation.current?.abort(); };
  }, [reload]);

  const expiresAt = view.state === 'ready' ? view.session.expiresAt : null;
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = window.setTimeout(() => {
      operation.current?.abort();
      operation.current = null;
      setBusy(false); setSelection(new Set()); setImportConsent(false);
      setEraseConfirmed(false); setEditing(null); setMessage(''); setError('Your session ended. Sign in to continue.');
      setView({state: 'signed-out'});
    }, Math.max(0, Math.min(expiresAt - Date.now(), 8 * 60 * 60 * 1000)));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  async function run(task: (csrf: string, signal: AbortSignal) => Promise<void>, success: string) {
    if (view.state !== 'ready' || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true); setError(''); setMessage('');
    try {
      await task(view.session.csrfToken, controller.signal);
      if (!controller.signal.aborted) setMessage(success);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CloudRequestError && cause.status === 401) {
        resetSelection(); setEraseConfirmed(false); setEditing(null); setView({state: 'signed-out'});
        setError('Your session ended. Sign in to continue.');
      } else if (cause instanceof CloudRequestError && cause.code === 'cloud_recent_auth_required') {
        setError('Sign in again before exporting or deleting your cloud data.');
      } else if (cause instanceof CloudRequestError && cause.code === 'watch_limit' && view.monitoring?.localEntitlements) {
        setError('No room for new wallets. Your saved wallets and evidence remain available.');
      } else if (cause instanceof CloudRequestError && cause.code === 'entitlement_unavailable') {
        setError('Could not verify local limits. No new wallets were imported.');
      } else {
        setError('The request was not confirmed. Refresh Cloud settings before retrying.');
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function loginButton(label: string) {
    return <form action="/cloud/auth/login" method="post"><button className={button} type="submit" disabled={busy}>{label}</button></form>;
  }

  function save(payload: ReturnType<typeof cloudImport>, onSuccess: () => void) {
    if (!payload) { setError('Select supported addresses and confirm storage with the current consent version.'); return; }
    void run(async (csrf, signal) => {
      const response = await cloudRequest('/watches/import', {method: 'POST', csrf, body: payload, signal});
      const {watches} = watchListSchema.parse(await response.json());
      if (!signal.aborted) {
        setView(current => current.state === 'ready' ? {...current, watches} : current);
        onSuccess();
      }
    }, 'Selected watches saved.');
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (view.state !== 'ready') return;
    const form = event.currentTarget;
    const data = new FormData(form);
    save(cloudImport([{chain: String(data.get('chain')), label: String(data.get('label')), address: String(data.get('address'))}],
      data.has('consent'), view.session.consentVersion), () => form.reset());
  }

  function rename(event: FormEvent<HTMLFormElement>, watchId: string) {
    event.preventDefault();
    const label = String(new FormData(event.currentTarget).get('label')).trim();
    if (!label) return;
    void run(async (csrf, signal) => {
      const response = await cloudRequest('/watches', {method: 'PATCH', watchId, csrf, body: {label}, signal});
      const result = z.object({watch: watchSchema}).parse(await response.json());
      if (!signal.aborted) {
        setView(current => current.state === 'ready'
          ? {...current, watches: current.watches.map(watch => watch.id === watchId ? result.watch : watch)} : current);
        setEditing(null);
      }
    }, 'Cloud label updated.');
  }

  async function download(csrf: string, signal: AbortSignal) {
    const response = await cloudRequest('/export', {method: 'POST', csrf, signal});
    if (!response.headers.get('content-disposition')?.startsWith('attachment;')) throw new Error('invalid_cloud_export');
    const data = await response.blob();
    if (signal.aborted) return;
    const url = URL.createObjectURL(data);
    const link = document.createElement('a');
    link.href = url; link.download = 'sigil-cloud-export.json'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function endSession(erase: boolean) {
    if (erase && !eraseConfirmed) return;
    void run(async (csrf, signal) => {
      await cloudRequest(erase ? '/account/erase' : '/logout', {
        method: 'POST', csrf, signal, body: erase ? {confirmation: 'erase-cloud-account-v1'} : undefined,
      });
      if (!signal.aborted) { resetSelection(); setEraseConfirmed(false); setEditing(null); setView({state: 'signed-out'}); }
    }, erase ? 'Sigil cloud account, watches and sessions deleted.' : 'Signed out.');
  }

  const sessionVersion = view.state === 'ready' ? view.session.consentVersion : '';
  const currentConsent = sessionVersion === CLOUD_CONSENT_VERSION;
  const displayed = view.state !== 'ready' ? [] : view.watchOrder === 'label'
    ? [...view.watches].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
    : view.watches;
  const monitoring = view.state === 'ready' ? view.monitoring : null;
  const byWatch = new Map(monitoring?.watches.map(item => [item.watchId, item]));

  return <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-6">
    <header className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"><Link href="/watchlist" className="console-link">Local watchlist</Link>
        <span className="border-l border-border pl-4 text-warning">Staging only</span></div>
      <h1 className="text-3xl font-semibold">Cloud settings</h1>
      <p className="text-subtle">{monitoring?.mode === 'synthetic_pilot'
        ? 'Synthetic monitoring pilot. No live security findings or notifications.'
        : monitoring?.mode === 'paused' ? 'Background monitoring and notifications are off.'
          : 'Monitoring status unavailable. Notifications are off.'} No automatic upload of local watchlists or scan history.</p>
      {monitoring?.health && monitoring.mode === 'synthetic_pilot' && (
        <dl aria-label="Synthetic pilot health" className="flex flex-wrap gap-x-6 gap-y-2 border-t border-border pt-3 text-sm">
          <div><dt className="font-semibold">Worker</dt><dd className="text-subtle">{workerHealthCopy[monitoring.health.worker]}</dd></div>
          {monitoring.health.sources.map(source => <div key={source.cluster}>
            <dt className="font-semibold">{source.cluster === 'devnet' ? 'Solana Devnet' : 'Solana Mainnet'}</dt>
            <dd className="text-subtle">{sourceHealthCopy[source.state]}</dd>
          </div>)}
        </dl>
      )}
    </header>
    <p role="status" className="text-sm text-primary-text">{message || (busy ? 'Working...' : view.state === 'loading' ? 'Loading settings...' : '')}</p>
    {error && <p role="alert" className="text-sm text-warning">{error}</p>}
    {view.state === 'signed-out' && <section className={section}><h2 className="text-xl font-semibold">Optional cloud account</h2>
      {loginButton('Sign in to cloud')}</section>}
    {view.state === 'unavailable' && <section className={section}><h2 className="text-xl font-semibold">Cloud unavailable</h2>
      <button className={button} onClick={() => { setView({state: 'loading'}); setReload(n => n + 1); }}>Retry</button></section>}
    {view.state === 'ready' && <>
      {monitoring?.localEntitlements && <CloudLocalLimits walletCount={view.watches.length} />}
      <section className={section}>
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-semibold">Cloud watches</h2>
          <button className={button} disabled={busy} onClick={() => {resetSelection(); setEraseConfirmed(false); setEditing(null); setMessage(''); setError(''); setView({state: 'loading'}); setReload(n => n + 1);}}>Refresh</button></div>
        <label className="block max-w-xs text-sm">Cloud watch order
          <select className={input} value={view.watchOrder} disabled={busy} onChange={event => {
            const watchOrder = watchOrderSchema.parse(event.target.value);
            void run(async (csrf, signal) => {
              const response = await cloudRequest('/preferences', {method: 'PATCH', csrf, signal, body: {watchOrder}});
              const {preferences} = preferencesResponse.parse(await response.json());
              if (!signal.aborted) setView(current => current.state === 'ready' ? {...current, watchOrder: preferences.watchOrder} : current);
            }, 'Cloud watch order saved.');
          }}>
            <option value="recent">Most recently added</option><option value="label">Label, A to Z</option>
          </select>
        </label>
        {!view.watches.length && <p className="text-sm text-subtle">No watches stored in this account.</p>}
        <ul className="divide-y divide-border">
          {displayed.map(watch => {
            const scan = byWatch.get(watch.id);
            const showEvm = monitoring?.evmPermissions === 'local_staging_v1' && watch.chain === 'eip155:1';
            return <li key={watch.id} className={`flex flex-col items-start justify-between gap-2 py-3 sm:flex-row ${showEvm ? '' : 'sm:items-center'}`}>
            <div className="min-w-0"><p className="break-words font-semibold">{watch.label}</p>
              <p className="text-sm text-subtle">{CLOUD_CHAINS.find(([id]) => id === watch.chain)?.[1] ?? watch.chain}</p>
              <code className="break-all text-xs text-subtle">{watch.address}</code>
              <p className="mt-2 text-sm text-subtle">{scan ? watchStatusCopy[scan.state]
                : monitoring?.mode === 'paused' ? 'Monitoring paused' : 'Monitoring status unavailable'}</p>
              {scan?.lastSuccessAt && <p className="text-xs text-subtle">Last comparable scan: <time dateTime={scan.lastSuccessAt}>{new Date(scan.lastSuccessAt).toLocaleString()}</time></p>}
              {scan?.nextDueAt && <p className="text-xs text-subtle">Next eligible attempt: <time dateTime={scan.nextDueAt}>{new Date(scan.nextDueAt).toLocaleString()}</time></p>}
              {monitoring?.mode === 'synthetic_pilot' && watch.chain.startsWith('solana:') && scan && scan.state !== 'unsupported' &&
                <CloudWatchHistory watchId={watch.id} watchLabel={watch.label} csrf={view.session.csrfToken} />}
              {monitoring?.mode === 'synthetic_pilot' && monitoring.privateInbox === true && watch.chain === 'solana:devnet' && scan?.state !== 'unsupported' &&
                <CloudWatchInbox watchId={watch.id} watchLabel={watch.label} csrf={view.session.csrfToken} />}
              {monitoring?.protocolExposure === 'drift-dfx' && watch.chain === 'solana:mainnet-beta' &&
                <CloudDfxPosition watchId={watch.id} watchLabel={watch.label} csrf={view.session.csrfToken} />}
              {monitoring?.protocolExposure === 'drift-dfx' && watch.chain === 'solana:devnet' &&
                <p className="text-xs text-subtle">Drift DFX is not supported on Devnet.</p>}
              {showEvm && <CloudEvmPermissions watchId={watch.id} watchLabel={watch.label} />}
            </div>
            {editing === watch.id ? <form className="flex w-full min-w-0 flex-wrap items-end gap-2 sm:w-auto" onSubmit={event => rename(event, watch.id)}>
              <label className="min-w-0 text-sm">Cloud label<input className={input} name="label" defaultValue={watch.label} maxLength={80} required disabled={busy} /></label>
              <button className={button} disabled={busy} type="submit">Save label</button>
              <button className={button} disabled={busy} type="button" onClick={() => setEditing(null)}>Cancel</button>
            </form> : <div className={`flex flex-wrap gap-2 ${showEvm ? 'shrink-0' : ''}`}>
            <button className={button} disabled={busy} aria-label={`Rename ${watch.label}`} onClick={() => setEditing(watch.id)}>Rename</button>
            <button className={button} disabled={busy} aria-label={`Remove ${watch.label} from cloud`} onClick={() => void run(async (csrf, signal) => {
              await cloudRequest('/watches', {method: 'DELETE', csrf, watchId: watch.id, signal});
              if (!signal.aborted) setView(current => current.state === 'ready'
                ? {...current, watches: current.watches.filter(item => item.id !== watch.id)} : current);
            }, 'Watch removed from cloud. The local entry was not changed.')}>Remove from cloud</button></div>}
          </li>;})}
        </ul>
      </section>
      {!currentConsent && <p role="status" className="text-warning">This version cannot record cloud consent. Adding and importing watches are disabled.</p>}
      <section className={section}><h2 className="text-xl font-semibold">Add a public address</h2>
        <form onSubmit={add}>
          <fieldset disabled={busy || !currentConsent} className="space-y-3 disabled:opacity-60">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">Network<select className={input} name="chain">{CLOUD_CHAINS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
              <label className="text-sm">Label<input className={input} name="label" maxLength={80} required /></label>
            </div>
            <label className="block text-sm">Public address<input className={input} name="address" maxLength={44} autoComplete="off" spellCheck={false} required /></label>
            <label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" name="consent" required />{consentText}</label>
            <button type="submit" className="console-button inline-flex items-center gap-2"><Plus size={16} aria-hidden /> Add cloud watch</button>
          </fieldset>
        </form>
      </section>
      <section className={section}>
        <h2 className="text-xl font-semibold">Import from this device</h2>
        {!entries.length ? <p className="text-sm text-subtle">No local watchlist entries on this origin.</p> :
          <fieldset disabled={busy || !currentConsent} className="space-y-3 disabled:opacity-60">
            <legend className="pb-2 text-sm text-subtle">Select entries ({selection.size}/{CLOUD_SELECTION_LIMIT})</legend>
            <div className="max-h-64 overflow-y-auto divide-y divide-border">{entries.map(entry =>
              <label className="flex min-h-11 items-start gap-3 py-2 text-sm" key={entry.id}>
                <input type="checkbox" className="mt-1" checked={selection.has(entry.id)}
                  disabled={selection.size >= CLOUD_SELECTION_LIMIT && !selection.has(entry.id)} onChange={event => {
                    const next = new Set(selection);
                    if (event.target.checked) next.add(entry.id); else next.delete(entry.id);
                    setSelection(next); setImportConsent(false);
                  }} />
                <span className="min-w-0 break-words">{entry.label} <span className="text-subtle">({entry.network})</span><br />
                  <code className="break-all text-xs text-subtle">{entry.address}</code></span>
              </label>)}</div>
            <label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" disabled={!selection.size} checked={importConsent}
              onChange={event => setImportConsent(event.target.checked)} />{consentText}</label>
            <button className="console-button" disabled={!selection.size || !importConsent}
              onClick={() => save(selectedCloudImport(entries, selection, importConsent, sessionVersion), resetSelection)}>Import selected</button>
          </fieldset>}
      </section>
      <section className={section}><h2 className="text-xl font-semibold">Account and data</h2>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy} onClick={() => void run(download, 'Cloud archive downloaded.')}><Download size={16} aria-hidden /> Export cloud data</button>
          {loginButton('Sign in again')}
          <button className={button} disabled={busy} onClick={() => endSession(false)}><LogOut size={16} aria-hidden /> Sign out</button>
        </div>
        <p className="text-sm text-subtle">Deletion removes Sigil cloud watches and signs out all Sigil sessions. It does not delete your identity-provider account or local entries.</p>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" disabled={busy} checked={eraseConfirmed}
          onChange={event => setEraseConfirmed(event.target.checked)} />Confirm permanent deletion of my Sigil cloud account.</label>
        <button className={`${button} border-destructive/60 text-destructive`} disabled={!eraseConfirmed || busy} onClick={() => endSession(true)}>Delete cloud account</button>
      </section>
    </>}
  </div>;
}
