import { TOKEN_2022_MINT_FIELDS, type Token2022Authorities, type Token2022Comparison } from '@/lib/solana-comparison';
import { solanaEvidenceUrl } from '@/lib/solana-actions';
import type { SolanaCluster } from '@/lib/solana-report';

export function SolanaToken2022Evidence({evidence, comparison, cluster}: {
  evidence: Token2022Authorities; comparison: Token2022Comparison | null; cluster: SolanaCluster;
}) {
  const link = (address: string) => <a href={solanaEvidenceUrl(address, cluster) ?? undefined} target="_blank"
    rel="noopener noreferrer" className="console-link break-all font-mono text-xs">{address}</a>;
  return <section aria-labelledby="token2022-heading" className="scroll-mt-24 space-y-2 border-t border-border py-4 text-sm">
    <h3 id="token2022-heading" className="text-base font-semibold">Token-2022 authority configuration</h3>
    <p>Recorded fields: {evidence.status} · {evidence.accounts.length} {evidence.accounts.length === 1 ? 'account' : 'accounts'} · {evidence.mints.length} {evidence.mints.length === 1 ? 'mint' : 'mints'}</p>
    <p className="text-subtle">Transfer behavior and effective rights are unverified. An account-level revoke does not remove a mint’s permanent delegate.</p>
    {comparison?.status === 'baseline' && <p>Baseline recorded. Check again for changes.</p>}
    {comparison?.status === 'unavailable' && <p className="text-amber-200">Comparison unavailable.{comparison.baseline && ' Previous baseline kept.'}</p>}
    {comparison?.status === 'compared' && <>
      <p>Finalized account slots {comparison.beforeSlot} and {comparison.afterSlot}. {comparison.changes.length
        ? 'Review the configuration changes below.'
        : comparison.compared ? 'No changes on comparable records.' : 'No matching records to compare.'}</p>
      {comparison.unmatched > 0 && <p className="text-subtle">{comparison.unmatched} unmatched records. No removals inferred.</p>}
      {comparison.changes.length > 0 && <ul className="divide-y divide-border">{comparison.changes.map(change =>
        <li key={`${change.address}:${change.role}`} className="space-y-1 py-2">
          <p className="font-medium">{change.role} changed</p>{link(change.address)}
          <p>Before: <span className="break-all">{change.before ?? 'None recorded'}</span><br />After: <span className="break-all">{change.after ?? 'None recorded'}</span></p>
        </li>)}</ul>}
    </>}
    {evidence.accountSlot !== null && <details data-evidence>
      <summary className="console-link min-h-8 py-2 font-medium">Token-2022 recorded evidence</summary>
      <p className="text-subtle">Finalized account slot {evidence.accountSlot} · Mint slot {evidence.mintSlot ?? 'not established'}</p>
      <ul className="divide-y divide-border">
        {evidence.accounts.map(row => <li key={row.account} className="space-y-1 py-2">
          <p>Account {link(row.account)} · {row.state}</p><p>Mint {link(row.mint)}</p>
          <p className="break-all">Close authority: {row.closeAuthority ?? 'Owner default'}</p>
          <p className="break-words text-subtle">Extensions: {row.extensions.join(', ') || 'None recorded'}</p>
        </li>)}
        {evidence.mints.map(row => <li key={row.mint} className="space-y-1 py-2">
          <p>Mint {link(row.mint)}</p>
          {TOKEN_2022_MINT_FIELDS.map(([field, label]) => <p key={field} className="break-all">{label}: {row[field] ?? 'None recorded'}</p>)}
          <p className="break-words text-subtle">Extensions: {row.extensions.join(', ') || 'None recorded'}</p>
        </li>)}
      </ul>
    </details>}
  </section>;
}
