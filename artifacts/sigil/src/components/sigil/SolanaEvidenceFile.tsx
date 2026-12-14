import { useId, useRef, useState, type ChangeEvent } from 'react';
import { Download, FileUp } from 'lucide-react';
import type { SolanaReport } from '@/lib/solana-report';
import { decodeSolanaEvidence, encodeSolanaEvidence, SOLANA_EVIDENCE_MAX_BYTES,
  type SolanaEvidenceFile } from '@/lib/solana-evidence-file';

const outcomes = {
  review: 'Delegate permission recorded',
  partial: 'Incomplete check',
  unavailable: 'Check unavailable',
  no_delegates_found: 'No ordinary delegates found in the checked scope',
};

export function DownloadSolanaEvidence({report, example}: {report: SolanaReport; example: boolean}) {
  const [failed, setFailed] = useState(false);
  return <div className="space-y-1">
    <button type="button" className="console-link inline-flex min-h-11 items-center gap-2 text-sm" onClick={() => {
      setFailed(false);
      const json = encodeSolanaEvidence(report, example ? 'synthetic_example' : 'recorded_rpc');
      if (!json) {setFailed(true); return;}
      const url = URL.createObjectURL(new Blob([json], {type: 'application/json'}));
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'sigil-solana-evidence-v1.json';
        link.click();
      } finally {window.setTimeout(() => URL.revokeObjectURL(url), 1000);}
    }}><Download className="size-4" aria-hidden="true" /> Download this report</button>
    <p className="text-xs text-subtle">JSON for this wallet only. Contains public addresses and recorded evidence.</p>
    {failed && <p role="alert" className="text-sm text-warning">This report could not be exported.</p>}
  </div>;
}

export function OpenSolanaEvidence() {
  const inputId = useId();
  const [file, setFile] = useState<SolanaEvidenceFile | null>(null);
  const [state, setState] = useState<'idle' | 'reading' | 'invalid'>('idle');
  const selection = useRef(0);

  async function open(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!selected) return;
    const current = ++selection.current;
    setFile(null);
    setState('reading');
    let parsed = null;
    try {
      if (selected.size <= SOLANA_EVIDENCE_MAX_BYTES) parsed = decodeSolanaEvidence(await selected.text());
    } catch { /* Unreadable files are treated like invalid files. */ }
    if (selection.current !== current) return;
    setState(parsed ? 'idle' : 'invalid');
    setFile(parsed);
  }

  return <details className="border-y border-border py-2" data-evidence>
    <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Open a saved Solana report</summary>
    <div className="space-y-3 pb-3">
      <label htmlFor={inputId} className="inline-flex items-center gap-2 text-sm font-medium">
        <FileUp className="size-4" aria-hidden="true" /> Solana report file
      </label>
      <input id={inputId} type="file" accept=".json,application/json" onChange={open}
        className="block min-h-11 w-full min-w-0 text-sm file:mr-2 file:min-h-10 file:rounded-md file:border file:border-border file:bg-secondary file:px-3 file:text-foreground" />
      {state === 'reading' && <p role="status" className="text-sm">Opening report...</p>}
      {state === 'invalid' && <p role="alert" className="text-sm text-warning">File could not be opened. Select a valid Sigil Solana v1 report (up to 1 MiB).</p>}
      {file && <EvidencePreview file={file} clear={() => {++selection.current; setFile(null);}} />}
    </div>
  </details>;
}

function EvidencePreview({file, clear}: {file: SolanaEvidenceFile; clear: () => void}) {
  const {report} = file;
  return <section aria-label="Opened Solana report" className="min-w-0 space-y-3 border-l-2 border-border pl-3 text-sm">
    <div role="status" className="space-y-1">
      <h2 className="text-base font-semibold">{outcomes[report.status]}</h2>
      <p className="text-warning">{file.source === 'synthetic_example' ? 'Synthetic example, not a live scan.' :
        'The file claims a recorded RPC snapshot; its origin was not verified.'}</p>
      <p className="text-subtle">Unverified file. Not a current check, audit, or signing clearance.</p>
    </div>
    {report.coverage.some(c => c.status !== 'complete') &&
      <p className="text-warning">Coverage is incomplete. Missing checks do not establish absence of exposure.</p>}
    <dl className="grid gap-2 sm:grid-cols-2">
      <div className="min-w-0"><dt className="font-medium">Wallet</dt><dd className="break-all font-mono">{report.wallet}</dd></div>
      <div><dt className="font-medium">Network</dt><dd>{report.cluster}</dd></div>
      <div><dt className="font-medium">Recorded time</dt><dd><time dateTime={report.generatedAt}>{report.generatedAt}</time></dd></div>
      <div><dt className="font-medium">Recorded finalized slots</dt>
        <dd>{report.slotRange ? `${report.slotRange.min} - ${report.slotRange.max}` : 'Not established'}</dd></div>
    </dl>
    <ul aria-label="Recorded coverage" className="space-y-1">
      {report.coverage.map((row, i) => <li key={row.program}>{i === 0 ? 'Legacy SPL' : 'Token-2022'}: {row.status}</li>)}
    </ul>
    {report.delegates.length > 0 && <details className="border-t border-border pt-2">
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Recorded delegate permissions ({report.delegates.length})</summary>
      <ul className="divide-y divide-border">
        {report.delegates.map(row => <li key={row.account} className="space-y-2 py-3">
          <dl className="grid gap-2 sm:grid-cols-2">
            <div className="min-w-0"><dt>Token account</dt><dd className="break-all font-mono">{row.account}</dd></div>
            <div className="min-w-0"><dt>Delegate</dt><dd className="break-all font-mono">{row.delegate}</dd></div>
            <div><dt>Account state</dt><dd>{row.state}</dd></div>
            <div><dt>Raw balance</dt><dd className="break-all font-mono">{row.balanceRaw}</dd></div>
            <div><dt>Raw delegated limit</dt><dd className="break-all font-mono">{row.delegatedRaw}</dd></div>
            <div><dt>Raw spendable bound</dt><dd className="break-all font-mono">{row.spendableRaw}</dd></div>
          </dl>
        </li>)}
      </ul>
    </details>}
    <details className="border-t border-border pt-2">
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Recorded evidence and limits</summary>
      <pre className="whitespace-pre-wrap break-all text-xs text-subtle">{JSON.stringify(file, null, 2)}</pre>
    </details>
    <button type="button" className="console-link min-h-11" onClick={clear}>Close opened report</button>
  </section>;
}
