import { ArrowRight, ExternalLink } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'wouter';
import { threatCheckView, type ThreatCheck } from '@/lib/monitor-threat-checks';

const statusLabels = {
  review: 'Incident match', checked: 'Checked scope', partial: 'Incomplete check',
  stale: 'Stale evidence', unavailable: 'Registry unavailable', unchecked: 'Not checked',
};
const ruleLabels = {'legacy-spl-delegate-v1': 'Legacy SPL delegate', 'wallet-owner-v1': 'Wallet account owner'};
const resultLabels = {exposure_found: 'Match observed', no_exposure_found: 'No match observed', unknown: 'Unknown', retracted: 'Retracted'};
const formatTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});

function CheckRow({check, now}: {check: ThreatCheck; now: number}) {
  const id = useId();
  const view = threatCheckView(check, now);
  const chain = check.cluster === 'mainnet-beta' ? 'Mainnet' : 'Devnet';
  const status = view.matches ? statusLabels.review : statusLabels[view.status];
  const qualification = view.matches && view.unknown ? ' · Incomplete coverage' : '';
  const link = `/solana?${new URLSearchParams({wallet: check.wallet, cluster: check.cluster})}`;
  return <li className="space-y-2 border-t border-border py-3">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <p className="font-medium">{status}{qualification}</p>
      <span role="status" className="sr-only">{chain} wallet ending {check.wallet.slice(-5)}: {status}{qualification}.</span>
      <time dateTime={new Date(check.evaluatedAt).toISOString()} className="text-xs text-subtle">{formatTime.format(check.evaluatedAt)}</time>
    </div>
    <p id={`${id}-scope`} className="flex flex-wrap items-baseline gap-x-2 text-xs text-subtle">
      <span className="min-w-0 break-all font-mono">{check.wallet}</span><span>{chain}</span>
    </p>
    {view.matches !== null ? <p className="text-sm">{check.rules.length} reviewed {check.rules.length === 1 ? 'rule' : 'rules'} · {view.matches} {view.matches === 1 ? 'match' : 'matches'} · {view.nonmatches} {view.nonmatches === 1 ? 'nonmatch' : 'nonmatches'} · {view.unknown} unresolved</p> :
      <p className="text-sm text-subtle">{view.status === 'stale' ? 'Previous outcome is historical. Recheck this wallet for current evidence.' :
        view.status === 'unavailable' ? 'Current incident coverage was not established.' : 'No reviewed rules were available for this cluster.'}</p>}
    {check.rules.length > 0 && <details data-evidence>
      <summary className="console-link min-h-11 w-fit py-3 text-sm">Reviewed rule evidence</summary>
      {check.evidenceAt !== null && <p className="text-xs text-subtle">
        Wallet evidence observed <time dateTime={new Date(check.evidenceAt).toISOString()}>{formatTime.format(check.evidenceAt)}</time>
      </p>}
      <ul className="divide-y divide-border text-sm">
        {check.rules.map(rule => <li key={rule.id} className="space-y-1 py-2">
          <p id={`${id}-${rule.id}`} className="break-words font-medium">{rule.title}</p>
          <p className="text-subtle">{ruleLabels[rule.policy]} · Revision {rule.sequence} · {view.status === 'stale' ? 'Historical: ' : ''}{resultLabels[rule.status]}
            {rule.slot !== null && ` · Finalized slot ${rule.slot}`}</p>
          {rule.sources.map((source, index) => <a key={`${index}:${source}`} href={source} target="_blank" rel="noopener noreferrer"
            aria-describedby={`${id}-${rule.id}`}
            className="console-link mr-4 inline-flex min-h-11 items-center gap-1">Source {index + 1}<ExternalLink className="h-3 w-3" aria-hidden="true" /></a>)}
        </li>)}
      </ul>
    </details>}
    <Link href={link} aria-describedby={`${id}-scope`} className="console-link inline-flex min-h-11 w-fit items-center gap-2 text-sm">
      Recheck wallet <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
    </Link>
  </li>;
}

export function MonitorThreatChecks({checks, now}: {checks: readonly ThreatCheck[]; now: number}) {
  const rank = (check: ThreatCheck) => check.rules.some(rule => rule.status === 'exposure_found') ? 0 : 1;
  const ranked = [...checks].sort((a, b) => rank(a) - rank(b) || b.evaluatedAt - a.evaluatedAt);
  const rows = (items: ThreatCheck[]) => items.map(check => <CheckRow key={`${check.cluster}:${check.wallet}`} check={check} now={now} />);
  return <section aria-labelledby="monitor-threat-heading">
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h2 id="monitor-threat-heading" className="font-display text-lg font-semibold">Recent incident checks</h2>
      <p className="text-xs text-subtle">This tab · Exact reviewed rules only</p>
    </div>
    {ranked.length ? <>
      <ul>{rows(ranked.slice(0, 3))}</ul>
      {ranked.length > 3 && <details>
        <summary className="console-link min-h-11 py-3 text-sm">More incident checks ({ranked.length - 3})</summary>
        <ul>{rows(ranked.slice(3))}</ul>
      </details>}
    </> : <p className="text-sm text-subtle">No reviewed incident checks in this tab.</p>}
  </section>;
}
