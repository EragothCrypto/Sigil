import { ArrowRight } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'wouter';
import type { MonitorRow, MonitorState } from '@/lib/monitor-command';

const statusLabels: Record<MonitorState, string> = {
  review: 'Review', stale: 'Stale', unavailable: 'Unavailable', unchecked: 'Not checked',
  partial: 'Limited coverage', checked: 'Checked scope',
};
const checkedTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});

export function MonitorEvidenceRow({row}: {row: MonitorRow}) {
  const id = useId();
  return <li className="grid min-w-0 gap-2 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_11rem] md:gap-6">
    <div className="min-w-0">
      <p id={`${id}-label`} className="break-words font-semibold [overflow-wrap:anywhere]">{row.label}</p>
      <p className="mt-1 break-all font-mono text-xs text-subtle">{row.address}</p>
      <p id={`${id}-scope`} className="mt-1 text-xs text-subtle">{row.network} · {row.source}</p>
    </div>
    <div>
      <p className={row.state === 'checked' ? 'font-medium' : 'font-medium text-amber-200'}>{statusLabels[row.state]}</p>
      <p className="mt-1 text-sm">{row.reason}</p>
      {row.checkedAt && <time dateTime={row.checkedAt} className="mt-1 block text-xs text-subtle">{checkedTime.format(new Date(row.checkedAt))}</time>}
    </div>
    <div className="flex flex-wrap items-start gap-x-4 md:flex-col md:gap-x-0">
      <Link href={row.href} aria-describedby={`${id}-label ${id}-scope`} className="console-link inline-flex min-h-11 w-fit items-center gap-2 text-sm">
        {row.action}<ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
      </Link>
      {row.historyHref && <Link href={row.historyHref} aria-describedby={`${id}-label ${id}-scope`} className="console-link inline-flex min-h-11 w-fit items-center text-sm">View saved snapshots</Link>}
    </div>
  </li>;
}
