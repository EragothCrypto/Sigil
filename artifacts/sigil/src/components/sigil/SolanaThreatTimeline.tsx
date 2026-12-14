import { useEffect, useRef, useState } from 'react';
import { advanceSolanaExposure, type ExposureProjection } from '@/lib/solana-exposure-transition';
import { fetchSolanaThreatRegistry, type RegistryRevision } from '@/lib/solana-threat-registry';
import { solanaEvidenceUrl } from '@/lib/solana-actions';
import { monitorHomeEnabled } from '@/lib/monitor-flags';
import { recordThreatCheck, summarizeThreatCheck } from '@/lib/monitor-threat-checks';
import type { SolanaCluster, SolanaReport } from '@/lib/solana-report';

type Scope = {wallet: string; cluster: SolanaCluster};
type Result = ReturnType<typeof advanceSolanaExposure>;
type Event = NonNullable<Result['event']> & {title: string};
const eventText = {
  opened: 'Exposure observed', reopened: 'Exposure observed again', worsened: 'Exposure increased',
  improved: 'Exposure decreased', changed: 'Exposure evidence changed', resolved: 'Matching permission no longer observed',
  corrected: 'Reviewed scope corrected', retracted: 'Registry claim retracted',
};

function reflect(previous: Map<string, ExposureProjection>, revisions: RegistryRevision[], scope: Scope, report: SolanaReport | null, now: number) {
  const projections = new Map<string, ExposureProjection>();
  const events: Event[] = [];
  for (const revision of revisions) {
    const {state, event} = advanceSolanaExposure(previous.get(revision.id) ?? null, scope, revision, report, now);
    projections.set(revision.id, state);
    if (event) events.push({...event, title: revision.title});
  }
  return {projections, events};
}

export function SolanaThreatTimeline({wallet, cluster, report}: Scope & {report: SolanaReport | null}) {
  const [catalog, setCatalog] = useState<RegistryRevision[] | null>(null);
  const acceptedCatalog = useRef<RegistryRevision[] | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  const [timeline, setTimeline] = useState({
    projections: new Map<string, ExposureProjection>(), events: [] as Event[],
    catalog: null as RegistryRevision[] | null, report: null as SolanaReport | null,
  });
  const active = useRef<AbortController | null>(null);
  const journaled = useRef<{catalog: RegistryRevision[] | null; report: SolanaReport | null} | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function refresh() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus('loading');
    try {
      const incoming = await fetchSolanaThreatRegistry(`${import.meta.env.BASE_URL}solana-threat-registry-v1.json`,
        AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]));
      if (controller.signal.aborted) return;
      const scoped = incoming.filter(revision => revision.cluster === cluster);
      const prior = acceptedCatalog.current ?? [];
      if (prior.some(old => {
        const next = scoped.find(r => r.id === old.id);
        return !next || next.policy !== old.policy || next.sequence < old.sequence ||
          (next.sequence === old.sequence && JSON.stringify(next) !== JSON.stringify(old));
      })) throw new Error('Registry revision rolled back or conflicted.');
      acceptedCatalog.current = scoped;
      setCatalog(scoped);
      setStatus('ready');
    } catch {
      if (!controller.signal.aborted) setStatus('unavailable');
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  useEffect(() => {
    if (!catalog?.length || status !== 'ready') return;
    function evaluate() {
      const now = Date.now();
      setTimeline(previous => {
        const {projections, events} = reflect(previous.projections, catalog ?? [], {wallet, cluster}, report, now);
        const existingIds = new Set(previous.events.map(event => event.id));
        return {projections, catalog, report,
          events: [...events.filter(event => !existingIds.has(event.id)), ...previous.events].slice(0, 20)};
      });
    }
    evaluate();
    const expiry = [report ? Date.parse(report.generatedAt) + 120001 : 0, ...catalog.map(r => r.validUntil)]
      .filter(t => t > Date.now()).sort((a, b) => a - b);
    const timers = expiry.filter(t => t - Date.now() <= 2147483647)
      .map(t => window.setTimeout(evaluate, Math.max(0, t - Date.now())));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [catalog, cluster, report, status, wallet]);

  useEffect(() => {
    if (!monitorHomeEnabled) return;
    if (status === 'unavailable') {
      journaled.current = null;
      recordThreatCheck(summarizeThreatCheck({wallet, cluster}, status, [], new Map(), null, Date.now()));
      return;
    }
    if (status !== 'ready' || !catalog || (catalog.length > 0 && (timeline.catalog !== catalog || timeline.report !== report))) return;
    if (journaled.current?.catalog === catalog && journaled.current.report === report) return;
    journaled.current = {catalog, report};
    recordThreatCheck(summarizeThreatCheck({wallet, cluster}, status, catalog, timeline.projections, report, Date.now()));
  }, [catalog, cluster, report, status, timeline, wallet]);

  return <section aria-label="Reviewed threat timeline" className="space-y-3 border-y border-border py-4 text-sm">
    <h3 className="text-base font-semibold">Reviewed threat timeline</h3>
    <button type="button" className="console-link min-h-11" disabled={status === 'loading'} onClick={refresh}>Check reviewed registry</button>
    <p role="status" className="text-subtle">
      {status === 'idle' && 'Registry not checked.'}
      {status === 'loading' && 'Reading reviewed registry…'}
      {status === 'unavailable' && 'Registry unavailable. Current exposure could not be checked.'}
      {status === 'ready' && catalog?.length === 0 && 'No reviewed registry entries for this cluster. Exposure was not checked.'}
      {status === 'ready' && !!catalog?.length && 'Only the relationships named by these incident rules are checked.'}
    </p>
    {status === 'ready' && timeline.catalog === catalog && timeline.report === report && catalog?.map(revision => {
      const projection = timeline.projections.get(revision.id);
      if (!projection || projection.sequence !== revision.sequence) return null;
      const ownerRule = revision.policy === 'wallet-owner-v1';
      const result = projection.status === 'exposure_found' ? ownerRule ? 'Matching wallet owner observed' : 'Matching permission observed' :
        projection.status === 'no_exposure_found' ? ownerRule ? 'No match for this incident’s account and owner' : 'No matching permission observed in the checked scope' :
        projection.status === 'retracted' ? 'Registry claim retracted' : 'Current exposure unknown';
      return <div key={revision.id} className="space-y-2">
        <p className="font-medium">{result}</p>
        {ownerRule && projection.status === 'exposure_found' && <p>{revision.guidance}</p>}
        {ownerRule && projection.status === 'unknown' && <p className="text-subtle">A fresh finalized owner observation is required. Check the wallet again.</p>}
        <details data-evidence>
        <summary className="console-link min-h-8">{revision.title}</summary>
        {ownerRule && <>
          <p>The owner program governs account data changes and debits. This read does not establish program behavior, current loss, control of other assets, or signing safety.</p>
          <p className="text-subtle">Published case: {new Date(revision.incidentAt).toLocaleDateString(undefined, {timeZone: 'UTC'})} (UTC)</p>
          {projection.status === 'no_exposure_found' && report?.walletOwner?.status === 'observed' && <p className="break-all">
            Recorded owner: {report.walletOwner.owner} at finalized slot {projection.slot}.
          </p>}
          {projection.status === 'exposure_found' && <a className="console-link inline-flex min-h-8 items-center"
            href={solanaEvidenceUrl(wallet, cluster) ?? undefined} target="_blank" rel="noopener noreferrer">Current account in explorer</a>}
        </>}
        {projection.status === 'exposure_found' && <ul>
          {projection.matches.map(match => <li key={match.account} className="break-all font-mono text-xs">
            {match.account} · {'owner' in match ? `Owner ${match.owner} · Finalized slot ${projection.slot}` :
              `Delegate ${match.delegate} · Raw allowance ${match.delegatedRaw}`}
          </li>)}
        </ul>}
        <p className="text-subtle">Revision {revision.sequence} · Reviewed by {revision.reviewer}</p>
        <ul>{revision.sources.map((source, index) => <li key={index}>
          <a className="console-link inline-flex min-h-8 items-center" href={source} target="_blank" rel="noopener noreferrer">Source {index + 1}</a>
        </li>)}</ul>
        </details>
      </div>;
    })}
    {timeline.events.length > 0 && <ol aria-label="Threat changes in this session" className="divide-y divide-border">
      {timeline.events.map(event => <li key={event.id} className="py-2">
        <p className="font-medium">{eventText[event.kind]} · {event.title}</p>
        <p className="text-subtle">Revision {event.sequence}{event.slot === null ? '' : ` · ${event.policy === 'wallet-owner-v1' ? 'Finalized wallet owner slot' : 'Legacy SPL slot'} ${event.slot}`}</p>
      </li>)}
    </ol>}
  </section>;
}
