import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, RefreshCw } from 'lucide-react';
import { z } from 'zod';
import { cloudRequest, CloudRequestError } from '@/lib/cloud-settings';

const slot = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const stamp = z.string().datetime({offset:true});
const amount = z.string().regex(/^(0|[1-9][0-9]{0,20})$/);
const position = z.object({
  version:z.literal('dfx-held-v1'), state:z.enum(['current_position','restricted_position','no_match']),
  accountSlot:slot, deploymentSlot:z.literal(451496928), capturedAt:stamp,
  balanceRaw:amount, frozenRaw:amount, accountCount:z.number().int().min(0).max(20),
  historyCoverage:z.enum(['not_requested','bounded','partial','unavailable']),
  history:z.array(z.object({signature:z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/),slot,
    invocation:z.enum(['top_level','inner'])})).max(3),
}).superRefine((item, ctx) => {
  const valid = item.state === 'current_position' ? item.balanceRaw !== '0'
    : item.balanceRaw === '0' && (item.state === 'restricted_position' ? item.frozenRaw !== '0' : item.frozenRaw === '0');
  if (!valid || (item.history.length > 0 && !['bounded','partial'].includes(item.historyCoverage))) {
    ctx.addIssue({code:z.ZodIssueCode.custom,message:'Invalid scoped evidence'});
  }
});
const view = z.object({watchId:z.string().uuid(),optedIn:z.boolean(),includeHistory:z.boolean(),latestFresh:z.boolean(),latest:position.nullable()});
const archive = z.object({version:z.literal('cloud-dfx-archive-v1'),watchId:z.string().uuid(),items:z.array(position).max(5)});
const capture = z.object({stored:z.boolean(),report:z.object({reportVersion:z.literal('solana-dfx-report-v1'),
  current:z.object({state:z.enum(['current_position','restricted_position','no_match','incomplete','unsupported'])})})});
const button = 'inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm font-semibold hover:bg-secondary disabled:opacity-50';
const source = 'https://www.drift.trade/updates/dfx-claim-and-redemptions';
const maxAge = 120_000;

function units(raw: string) {
  const padded = raw.padStart(7,'0');
  const fraction = padded.slice(-6).replace(/0+$/,'');
  return padded.slice(0,-6) + (fraction ? '.' + fraction : '');
}

export function CloudDfxPosition({watchId,watchLabel,csrf}: {watchId:string; watchLabel:string; csrf:string}) {
  const [open,setOpen]=useState(false);
  const id = `dfx-${watchId}`;
  return <div className="mt-1">
    <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4"
      aria-controls={id} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} Drift DFX for ${watchLabel}`} onClick={()=>setOpen(!open)}>
      {open ? 'Hide' : 'Show'} Drift DFX
    </button>
    <div id={id} hidden={!open}>{open && <DfxDetails watchId={watchId} csrf={csrf}/>}</div>
  </div>;
}

function DfxDetails({watchId,csrf}: {watchId:string;csrf:string}) {
  const [data,setData] = useState<z.infer<typeof view> | null>(null);
  const [history,setHistory] = useState(false);
  const [message,setMessage] = useState('Loading Drift DFX.');
  const [busy,setBusy] = useState(false);
  const [failedCheck,setFailedCheck] = useState(false);
  const [expired,setExpired] = useState(false);
  const active = useRef<AbortController | null>(null);

  async function read(signal:AbortSignal) {
    const r = await cloudRequest('/monitoring/watches',{watchId,dfx:'watch',signal});
    const result = view.parse(await r.json());
    if (result.watchId !== watchId || (!result.optedIn && (result.includeHistory || result.latest !== null)) ||
        (!result.includeHistory && result.latest?.history.length)) throw new Error('invalid_dfx_scope');
    if (!signal.aborted) {setData(result);setHistory(result.includeHistory);}
  }
  useEffect(()=>{
    const controller=new AbortController();
    void read(controller.signal).then(()=>{if(!controller.signal.aborted)setMessage('');})
      .catch(()=>{if(!controller.signal.aborted)setMessage('Drift DFX settings unavailable.');});
    return ()=>{controller.abort();active.current?.abort();};
  },[watchId]);
  const capturedAt = data?.latest?.capturedAt;
  useEffect(()=>{
    const remaining = capturedAt ? Date.parse(capturedAt)+maxAge-Date.now() : 0;
    setExpired(remaining <= 0);
    if(remaining>0){
      const timer=window.setTimeout(()=>setExpired(true),remaining);
      return ()=>window.clearTimeout(timer);
    }
    return undefined;
  },[capturedAt]);

  async function run(kind:'consent'|'capture'|'export', enabled = true) {
    if(active.current)return;
    const controller=new AbortController();
    active.current=controller;
    const signal=controller.signal;
    setBusy(true);
    try {
      if(kind==='consent'){
        await cloudRequest('/monitoring/watches',{watchId,dfx:'watch',method:'PATCH',csrf,signal,
          body:{enabled,includeHistory:enabled && history}});
        if(signal.aborted)return;
        // Never keep pre-opt-out evidence visible while the authoritative state reloads.
        setData(null);
        await read(signal);
        if(!signal.aborted){setFailedCheck(false);setMessage(enabled ? 'DFX consent saved.' : 'DFX consent and stored evidence removed.');}
      } else if(kind==='capture'){
        setFailedCheck(false);
        setMessage('Checking finalized DFX evidence.');
        const r=await cloudRequest('/monitoring/watches',{watchId,dfx:'capture',method:'POST',csrf,signal,body:{}});
        const checked=capture.parse(await r.json());
        if(signal.aborted)return;
        if(!checked.stored || ['incomplete','unsupported'].includes(checked.report.current.state)){
          setFailedCheck(true);
          setMessage('Current DFX position not established. No new result was stored.');
          return;
        }
        await read(signal);
        if(!signal.aborted)setMessage('DFX check recorded.');
      } else {
        const r=await cloudRequest('/monitoring/watches',{watchId,dfx:'export',method:'POST',csrf,signal,body:{}});
        const raw=await r.text();
        if(archive.parse(JSON.parse(raw)).watchId!==watchId || !r.headers.get('Content-Disposition')?.startsWith('attachment;')){
          throw new Error('invalid_dfx_archive');
        }
        if(signal.aborted)return;
        const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
        const link=document.createElement('a');
        link.href=url;link.download='sigil-dfx-export.json';link.click();
        window.setTimeout(()=>URL.revokeObjectURL(url),1000);
        setMessage('DFX archive downloaded.');
      }
    } catch (error) {
      if(signal.aborted)return;
      if(kind==='capture')setFailedCheck(true);
      setMessage(error instanceof CloudRequestError && error.code==='cloud_recent_auth_required'
        ? 'Sign in again to enable DFX or export data.'
        : kind==='capture' ? 'Current DFX position not established. Retry or reopen the check.' : 'DFX request unavailable.');
    } finally {active.current=null;if(!signal.aborted)setBusy(false);}
  }

  const latest = data?.latest;
  const fresh = !!latest && !!data?.latestFresh && Date.parse(latest.capturedAt) + maxAge > Date.now() && !expired && !failedCheck;
  return <section className="min-w-0 space-y-3 border-l border-border pl-3 text-sm" aria-label="Drift DFX recovery position" aria-busy={busy}>
    <div>
      <h3 className="font-semibold">Drift DFX recovery position</h3>
      <p className="text-xs text-subtle">Solana Mainnet · Held DFX only. No unclaimed allocations or original loss assessed.</p>
    </div>
    <p role="status" className="text-xs text-subtle">{message}</p>
    {data && <>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={history}
        disabled={busy} onChange={event=>setHistory(event.target.checked)} /> Include recent protocol activity</label>
      {data.optedIn && history!==data.includeHistory &&
        <p className="text-xs text-subtle">Changing history consent clears previously stored DFX evidence.</p>}
      <div className="flex flex-wrap gap-2">
        {!data.optedIn || history!==data.includeHistory
          ? <button type="button" className={button} disabled={busy} onClick={()=>void run('consent')}>{data.optedIn ? 'Save DFX scope' : 'Enable DFX check'}</button>
          : <button type="button" className={button} disabled={busy} onClick={()=>void run('capture')}><RefreshCw size={16} aria-hidden/> Check DFX now</button>}
        {data.optedIn && <button type="button" className={button} disabled={busy} onClick={()=>void run('export')}><Download size={16} aria-hidden/> Export DFX</button>}
        {data.optedIn && <button type="button" className={button} disabled={busy} onClick={()=>void run('consent',false)}>Turn off DFX</button>}
      </div>
      {latest && <div className="space-y-2 border-t border-border pt-3">
        <p className="font-semibold">{fresh ? latest.state==='current_position' ? 'Current DFX position observed'
          : latest.state==='restricted_position' ? 'Frozen DFX position observed' : latest.history.length ? 'Historical activity only' : 'No directly held DFX in checked scope'
          : 'Previous DFX evidence is not current'}</p>
        <p className="text-xs text-subtle">Finalized slot {latest.accountSlot} · <time dateTime={latest.capturedAt}>{new Date(latest.capturedAt).toLocaleString()}</time></p>
        {fresh && latest.state!=='no_match' && <p className="break-all">{units(latest.balanceRaw)} DFX{latest.frozenRaw!=='0' ? ` · ${units(latest.frozenRaw)} frozen` : ''}</p>}
        {latest.historyCoverage!=='not_requested' && <p className="text-xs text-subtle">History: {latest.historyCoverage==='bounded' ? 'limited window' : latest.historyCoverage}.</p>}
        <details>
          <summary className="cursor-pointer py-1 text-xs font-semibold">Recorded evidence</summary>
          <p className="text-xs text-subtle">Program deployment slot {latest.deploymentSlot}. Holdings do not establish original victim status.</p>
          {!!latest.history.length && <ul className="mt-2 space-y-2 text-xs text-subtle">{latest.history.map(receipt=><li key={receipt.signature} className="break-all">
            {receipt.invocation==='inner' ? 'Inner call' : 'Direct call'} at slot {receipt.slot}<br/><code>{receipt.signature}</code>
          </li>)}</ul>}
        </details>
      </div>}
    </>}
    <a className="inline-flex min-h-8 max-w-full items-center gap-1 text-xs font-semibold underline underline-offset-4"
      href={source} target="_blank" rel="noreferrer">Official Drift recovery notice <ExternalLink size={13} aria-hidden/></a>
  </section>;
}
