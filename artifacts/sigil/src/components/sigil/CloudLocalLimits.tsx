import { useEffect, useState } from 'react';
import { z } from 'zod';
import { cloudRequest } from '@/lib/cloud-settings';

const policy = z.object({version: z.literal('local-entitlements-v1'), state: z.literal('ready')}).and(z.union([
  z.object({tier: z.literal('compact_test'), walletLimit: z.literal(3), intervalHours: z.literal(48)}),
  z.object({tier: z.literal('expanded_test'), walletLimit: z.literal(10), intervalHours: z.literal(24)}),
]));
type Policy = z.infer<typeof policy>;

export function CloudLocalLimits({walletCount}: {walletCount: number}) {
  const [result, setResult] = useState<Policy | 'unavailable' | null>(null);
  useEffect(() => {
    const request = new AbortController();
    void cloudRequest('/entitlements', {signal: request.signal}).then(response => response.json()).then(data => {
      if (!request.signal.aborted) setResult(policy.parse(data));
    }).catch(() => { if (!request.signal.aborted) setResult('unavailable'); });
    return () => request.abort();
  }, []);
  return <section aria-labelledby="cloud-local-limits" className="space-y-2 border-t border-border pt-5 text-sm">
    <h2 id="cloud-local-limits" className="text-xl font-semibold">Local test limits</h2>
    {!result || result === 'unavailable' ? <p role="status" className="text-subtle">
      {result ? 'Limits unavailable. New imports and eligible background scans are paused; saved evidence remains accessible.' : 'Checking local limits.'}
    </p> : <>
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        <div><dt className="font-semibold">Saved wallets</dt><dd className="text-subtle">{walletCount} / {result.walletLimit}</dd></div>
        <div><dt className="font-semibold">Minimum time between scans per enrolled Devnet wallet</dt>
          <dd className="text-subtle">{result.intervalHours} hours</dd></div>
      </dl>
      {walletCount >= result.walletLimit && <p className="text-warning">No room for new wallets. Saved evidence remains accessible.</p>}
    </>}
  </section>;
}
