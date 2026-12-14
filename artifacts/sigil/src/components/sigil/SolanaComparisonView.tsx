import type { SolanaComparison } from '@/lib/solana-comparison';

const reasons = {
  scan_failed: 'The latest scan failed validation or could not complete.',
  legacy_incomplete: 'Complete legacy SPL coverage was unavailable.',
  scope_mismatch: 'The scans have incompatible scope or provenance.',
  slot_not_newer: 'The latest scan did not establish a newer finalized legacy SPL slot.',
  mint_mismatch: 'A token account had different mint identities across scans.',
};

const labels = {
  added: 'Newly observed delegate',
  no_longer_observed: 'Delegate no longer observed in the checked scope',
  replaced: 'Delegate address changed',
  allowance_changed: 'Recorded delegated allowance changed',
  account_state_changed: 'Token account state changed',
};

export function SolanaComparisonView({comparison}: {comparison: SolanaComparison}) {
  return <section aria-labelledby="solana-comparison-heading" className="space-y-3 border-y border-border py-4 text-sm">
    <h3 id="solana-comparison-heading" className="text-base font-semibold">What changed?</h3>
    <div aria-live="polite">
      {comparison.status === 'baseline' && <p>Baseline recorded at legacy SPL slot {comparison.slot}. Check this wallet again to compare.</p>}
      {comparison.status === 'unavailable' && <p className="text-amber-200">Comparison unavailable. {reasons[comparison.reason]}
        {comparison.baseline ? ' The last comparable baseline is kept.' : ' A complete legacy SPL check is needed to start a baseline.'}</p>}
      {comparison.status === 'compared' && <>
        <p className="text-subtle">Legacy SPL delegates at finalized slots {comparison.beforeSlot} and {comparison.afterSlot}.</p>
        <p className="mt-1">{comparison.changes.length ? 'Review the observed permission changes below.' : 'No delegate, allowance or delegated account state changes observed between these scans.'}</p>
      </>}
    </div>
    {comparison.status === 'compared' && comparison.changes.length > 0 && <ul className="divide-y divide-border">
      {comparison.changes.map(({account, kind, before, after}) => <li key={account} className="py-3">
        <p className="font-medium">{labels[kind]}</p>
        <p className="break-all font-mono text-xs text-subtle">{account}</p>
        {before && after && before.state !== after.state && <p className="mt-1 text-subtle">
          {after.state === 'frozen' ? 'Account is now frozen. The recorded delegate remains present.' :
            'Account is now initialized. Review the recorded delegate and ordinary bound.'}
        </p>}
        {kind === 'no_longer_observed' && <p className="mt-1 text-subtle">The scans cannot establish why the delegate is no longer present in the report.</p>}
        <details data-evidence className="mt-2">
          <summary className="console-link inline-flex min-h-8 items-center">Comparison evidence</summary>
          <dl className="grid gap-2 sm:grid-cols-2">
            {([['Previous', before], ['Latest', after]] as const).map(([label, value]) => <div key={label} className="min-w-0">
              <dt className="font-semibold">{label}</dt>
              <dd className="text-subtle">{value ? <>
                <p className="break-all">Mint <span className="font-mono">{value.mint}</span></p>
                <p className="break-all">Delegate <span className="font-mono">{value.delegate}</span></p>
                <p className="break-all">Raw allowance <span className="font-mono">{value.delegatedRaw}</span></p>
                <p>Account state {value.state}</p>
                <p className="break-all">Ordinary bound (raw) <span className="font-mono">{value.spendableRaw}</span></p>
              </> : 'No delegate observed in this snapshot.'}</dd>
            </div>)}
          </dl>
        </details>
      </li>)}
    </ul>}
    {comparison.status === 'compared' && <div className="space-y-2">
      <h4 className="font-semibold">Close authority changes</h4>
      {!comparison.closeAuthorityDiff ? <p className="text-subtle">Both scans need legacy close-authority evidence to compare.</p> :
        <>
          {comparison.closeAuthorityDiff.changes.length === 0 && <p className="text-subtle">
            {comparison.closeAuthorityDiff.compared ? 'No change observed on comparable token accounts.' : 'No token accounts could be compared.'}
          </p>}
          {comparison.closeAuthorityDiff.unmatched > 0 && <p className="text-subtle">
            {comparison.closeAuthorityDiff.unmatched} accounts could not be matched across scans. No authority conclusion was drawn for those accounts.
          </p>}
          {comparison.closeAuthorityDiff.changes.length > 0 && <ul className="divide-y divide-border">
            {comparison.closeAuthorityDiff.changes.map(({account, before, after}) => <li key={account} className="space-y-1 py-2">
              <p className="font-medium">Recorded close authority changed</p>
              <p className="break-all font-mono text-xs">{account}</p>
              <p className="break-all text-subtle">Previous: {before ?? 'Token-account owner (default)'}</p>
              <p className="break-all text-subtle">Latest: {after ?? 'Token-account owner (default)'}</p>
            </li>)}
          </ul>}
        </>}
    </div>}
    {comparison.status === 'compared' && <div className="space-y-2">
      <h4 className="font-semibold">Mint and freeze authority changes</h4>
      {!comparison.mintAuthorityDiff ? <p className="text-subtle">Comparison needs complete mint evidence at two increasing finalized slots.</p> :
        <>
          <p className="text-subtle">Finalized mint slots {comparison.mintAuthorityDiff.beforeSlot} and {comparison.mintAuthorityDiff.afterSlot}.</p>
          {comparison.mintAuthorityDiff.unmatched > 0 && <p className="text-subtle">
            {comparison.mintAuthorityDiff.unmatched} mints could not be compared.
          </p>}
          {!comparison.mintAuthorityDiff.changes.length && <p className="text-subtle">
            {comparison.mintAuthorityDiff.compared ? 'No issuer authority change observed on comparable mints.' : 'No mints could be compared.'}
          </p>}
          <ul className="divide-y divide-border">
            {comparison.mintAuthorityDiff.changes.map(change => <li key={`${change.mint}:${change.role}`} className="space-y-1 py-2">
              <p className="font-medium">{change.role === 'mintAuthority' ? 'Mint authority changed' : 'Freeze authority changed'}</p>
              <p className="break-all font-mono text-xs">{change.mint}</p>
              <p className="break-all text-subtle">Previous: {change.before ?? 'None recorded'}</p>
              <p className="break-all text-subtle">Latest: {change.after ?? 'None recorded'}</p>
            </li>)}
          </ul>
        </>}
    </div>}
  </section>;
}
