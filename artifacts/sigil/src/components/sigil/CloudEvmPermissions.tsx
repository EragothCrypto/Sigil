import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { z } from 'zod';
import { cloudRequest } from '@/lib/cloud-settings';
import { evmRemediation, OLD_SUSHI_ROUTER, sushiAllowanceReview } from '@/lib/evm-remediation';
import { localPermissionAssistantEnabled, PermissionAssistant } from './PermissionAssistant';
import { evmPermissionContext } from '@/lib/permission-assistant';

const address=z.string().regex(/^0x[a-f0-9]{40}$/);
const word=z.string().regex(/^0x[a-f0-9]{64}$/);
const integer=z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(value=>
  /^(0|[1-9][0-9]{0,77})$/.test(value)&&BigInt(value)<(1n<<256n));
const coverage=z.enum(['bounded','partial','unavailable']);
const asset=z.object({kind:z.enum(['erc20','erc721_token','nft_operator']),token:address,
  spender:address.optional(),tokenId:integer.optional(),state:z.enum(['zero','positive','unavailable','unsupported']),
  allowanceRaw:integer.optional(),balanceRaw:integer.optional(),fullRange:z.boolean().optional(),
  standard:z.enum(['erc721','erc1155']).optional()}).refine(item=>{
    if (item.kind==='erc20'&&item.state==='zero') return item.allowanceRaw==='0';
    return item.state!=='positive' || (!!item.spender && (item.kind==='erc20' ? !!item.allowanceRaw && item.allowanceRaw!=='0'
      : item.kind==='erc721_token' ? item.standard==='erc721' && item.tokenId!==undefined : !!item.standard));
  });
const view=z.object({version:z.literal('cloud-evm-watch-v1'),watchId:z.string().uuid(),
  state:z.enum(['paused','pending','stale','degraded','current','unsupported']),fresh:z.boolean(),
  capturedAt:z.string().datetime({offset:true}).nullable(),
  latest:z.object({version:z.literal('evm-permissions-v2'),chain:z.literal('eip155:1'),
    status:z.enum(['review','no_match','partial','unavailable']),anchor:z.object({number:integer,hash:word,finality:z.literal('finalized')}),
    discovery:z.object({coverage,windows:z.array(z.object({from:integer,to:integer,status:coverage})).max(4)}),
    items:z.array(asset).max(64),incident:z.object({
      outcome:z.enum(['verified_match','no_matching_permission','unavailable']),allowanceRaw:integer.nullable(),
    }).refine(d=>d.outcome==='unavailable'?d.allowanceRaw===null:d.allowanceRaw!==null &&
      (d.outcome==='no_matching_permission'?d.allowanceRaw==='0':d.allowanceRaw!=='0')).nullable(),
    proxy:z.object({comparison:z.enum(['first_observation','unchanged','implementation_changed','implementation_code_changed','incomplete']),
      observation:z.object({implementation:address,implementationCodeHash:word}).nullable()}).nullable(),
  }).refine(snapshot=>snapshot.status==='review' ||
    (snapshot.incident?.outcome!=='verified_match'&&!snapshot.items.some(item=>item.state==='positive'))).nullable(),
});
const stateCopy={paused:'Monitoring paused',pending:'No EVM snapshot yet',stale:'Snapshot is out of date',
  degraded:'Coverage is incomplete',current:'Finalized snapshot recorded',unsupported:'Unsupported watch'} as const;
const proxyCopy={first_observation:'First implementation observed',unchanged:'Same implementation at both checked blocks',
  implementation_changed:'Implementation address changed',implementation_code_changed:'Implementation bytecode changed',
  incomplete:'Implementation comparison unavailable'} as const;
type WatchView=z.infer<typeof view>;
type Snapshot=NonNullable<WatchView['latest']>;
type ScopedSnapshot={watchId:string;capturedAt:number;snapshot:Snapshot};
const weth='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
function eligibleSnapshot(data:WatchView|null,watchId:string) {
  return data?.watchId===watchId && data.fresh && (data.state==='current'||data.state==='degraded') &&
    !!data.latest && data.latest.status!=='unavailable';
}

export function CloudEvmPermissions({watchId,watchLabel}:{watchId:string; watchLabel:string}) {
  const [open,setOpen]=useState(false);
  const id='evm-permissions-'+watchId;
  return <div className="mt-1">
    <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4"
      aria-controls={id} aria-expanded={open} aria-label={`${open?'Hide':'Show'} EVM permissions for ${watchLabel}`} onClick={()=>setOpen(!open)}>
      {open?'Hide':'Show'} EVM permissions
    </button>
    <div id={id} hidden={!open}>{open && <EvmDetails key={watchId} watchId={watchId}/>}</div>
  </div>;
}

function EvmDetails({watchId}:{watchId:string}) {
  const refs=useId();
  const assistant=localPermissionAssistantEnabled();
  const [viewData,setData]=useState<WatchView|null>(null);
  const priorRead=useRef<ScopedSnapshot|null>(null);
  const [previousRead,setPrevious]=useState<ScopedSnapshot|null>(null);
  const [message,setMessage]=useState('Loading EVM evidence.');
  const [refresh,setRefresh]=useState(0);
  const [expired,setExpired]=useState(true);
  useEffect(()=>{
    const controller=new AbortController();
    setData(null);
    setPrevious(null);
    setMessage('Loading EVM evidence.');
    let timer:number|undefined;
    void (async()=>{
      const response=await cloudRequest('/monitoring/watches',{watchId,evmPermissions:true,signal:controller.signal});
      const result=view.parse(await response.json());
      if (result.watchId!==watchId || (result.latest && !result.capturedAt)) throw new Error('invalid_evm_watch_scope');
      if (controller.signal.aborted) return;
      const remaining=result.capturedAt ? Date.parse(result.capturedAt)+120000-Date.now() : 0;
      if (assistant && eligibleSnapshot(result,watchId) && result.latest && remaining>0 && remaining<=120000) {
        const capturedAt=Date.parse(result.capturedAt!);
        const earlier=priorRead.current;
        if (earlier?.watchId===watchId && capturedAt>=earlier.capturedAt &&
            BigInt(result.latest.anchor.number)>BigInt(earlier.snapshot.anchor.number) &&
            result.latest.anchor.hash!==earlier.snapshot.anchor.hash) setPrevious(earlier);
        priorRead.current={watchId,capturedAt,snapshot:result.latest};
      }
      setExpired(remaining<=0 || remaining>120000);
      if (remaining>0 && remaining<=120000) timer=window.setTimeout(()=>setExpired(true),remaining);
      setData(result);setMessage('');
    })().catch(()=>{if (!controller.signal.aborted) setMessage('EVM permissions unavailable.');});
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[watchId,refresh,assistant]);
  const snapshot=viewData?.watchId===watchId?viewData.latest:null;
  const previous=previousRead?.watchId===watchId?previousRead.snapshot:null;
  const fresh=eligibleSnapshot(viewData,watchId) && !expired;
  const rights=snapshot?.items.filter(item=>item.state==='positive') ?? [];
  const knownIncident = snapshot?.incident?.outcome==='verified_match' ? snapshot.incident : null;
  const previousIncident = previous?.incident?.outcome!=='unavailable' ? previous?.incident?.allowanceRaw : null;
  function previousAllowance(token:string,spender:string|undefined,raw:string|undefined|null) {
    return previous&&previousRead&&raw!=null ? {watchId:previousRead.watchId,chain:previous.chain,token,spender,allowanceRaw:raw,
      block:previous.anchor.number,blockHash:previous.anchor.hash}:undefined;
  }
  return <section aria-label="Ethereum permissions" className="w-full min-w-0 space-y-3 border-l border-border py-2 pl-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Ethereum permissions</h3>
      <button type="button" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border hover:bg-secondary"
        aria-label="Refresh recorded evidence" title="Refresh recorded evidence" onClick={()=>setRefresh(value=>value+1)}><RefreshCw size={16}/></button>
    </div>
    <p role="status" className="text-subtle">{message || (viewData && (snapshot && !fresh
      ? 'Previous evidence only. Current permissions are not established.' : stateCopy[viewData.state]))}</p>
    {snapshot && <>
      {fresh && snapshot.incident?.outcome==='verified_match' &&
        <p className="flex items-start gap-2 font-semibold text-warning"><AlertTriangle size={16} className="mt-0.5 shrink-0"/>
          <span>Review the WETH allowance to the old Sushi router.</span></p>}
      {fresh && knownIncident?.allowanceRaw && <>
        <p className="break-all text-xs">Spender: <code>{OLD_SUSHI_ROUTER}</code></p>
        <div id={refs+'-incident-guidance'}><RemediationGuide guidance={sushiAllowanceReview(true,knownIncident.allowanceRaw)}/></div>
      </>}
      {assistant && knownIncident?.allowanceRaw && <PermissionAssistant context={evmPermissionContext({
        chain:snapshot.chain,block:snapshot.anchor.number,fresh:!!fresh,state:'positive',kind:'erc20',
        token:weth,spender:OLD_SUSHI_ROUTER,watchId,blockHash:snapshot.anchor.hash,
        allowanceRaw:knownIncident.allowanceRaw,incident:true,previous:previousAllowance(weth,OLD_SUSHI_ROUTER,previousIncident),
      })} targets={{record:refs+'-incident',source:refs+'-incident-source',guidance:refs+'-incident-guidance',comparison:refs+'-previous'}} />}
      {fresh && rights.length>0 && <p>{rights.length} supported permission{rights.length===1?'':'s'} observed at the finalized block.</p>}
      {fresh && snapshot.status==='no_match' && <p>No matching permission in the checked scope.</p>}
      {fresh && snapshot.proxy && <p>{proxyCopy[snapshot.proxy.comparison]}. This does not establish malicious behavior.</p>}
      <p className="text-subtle">Finalized block <span className="font-mono">{snapshot.anchor.number}</span> · {snapshot.discovery.coverage} discovery</p>
      <details className="space-y-2 border-t border-border pt-2">
        <summary className="cursor-pointer font-semibold">Recorded evidence</summary>
        <p className="break-all font-mono text-xs">Block hash: {snapshot.anchor.hash}</p>
        {previous && <details id={refs+'-previous'} className="text-xs text-subtle">
          <summary className="cursor-pointer">Earlier observation in this view</summary>
          <p>Finalized block {previous.anchor.number}</p>
          <p className="break-all font-mono">{previous.anchor.hash}</p>
          {previousIncident!=null && <p>Old Sushi router: WETH allowance {previousIncident} raw units.</p>}
          <ul>{previous.items.filter(row=>row.kind==='erc20'&&row.token===weth&&(row.state==='zero'||row.state==='positive')&&
            row.spender&&row.allowanceRaw!=null).map((row,index)=><li className="break-all" key={index}>
              WETH allowance for {row.spender}: {row.allowanceRaw} raw units.
            </li>)}</ul>
        </details>}
        {snapshot.incident && <p id={refs+'-incident'}>Old Sushi router: {snapshot.incident.outcome==='unavailable' ? 'allowance unavailable'
          : `WETH allowance ${snapshot.incident.allowanceRaw} raw units`}.{' '}
          <a id={refs+'-incident-source'} className="underline underline-offset-4" href="https://www.sushi.com/blog/routeprocessor2-post-mortem" target="_blank" rel="noreferrer">Sushi incident report</a></p>}
        {snapshot.proxy?.observation && <p className="break-all font-mono text-xs">Recorded implementation: {snapshot.proxy.observation.implementation}</p>}
        {snapshot.discovery.windows.map(window=><p key={window.from} className="text-xs text-subtle">{window.from} to {window.to}: {window.status}</p>)}
        <ul className="divide-y divide-border">{snapshot.items.map((item,index)=><li id={`${refs}-item-${index}`} className="break-words py-2" key={index}>
          <p>{item.kind==='erc20'?'ERC-20 allowance':item.kind==='erc721_token'?'ERC-721 token approval':
            item.standard==='erc1155'?'ERC-1155 operator':item.standard==='erc721'?'ERC-721 operator':'NFT operator'}: {item.state}</p>
          <code className="break-all text-xs">{item.token}</code>
          {item.spender && <p className="break-all text-xs">Spender or operator: {item.spender}</p>}
          {item.tokenId && <p className="break-all text-xs">Token ID: {item.tokenId}</p>}
          {item.allowanceRaw!==undefined && <p className="break-all text-xs">Allowance: {item.allowanceRaw} raw units{item.fullRange?' (full range)':''}</p>}
          {item.balanceRaw!==undefined && <p className="break-all text-xs">Balance: {item.balanceRaw} raw units</p>}
          {item.state!=='zero' && <div id={`${refs}-guide-${index}`}><RemediationGuide guidance={evmRemediation({...item,fresh:!!fresh})}/></div>}
          {assistant && item.state!=='zero' && <PermissionAssistant context={evmPermissionContext({...item,chain:snapshot.chain,
            block:snapshot.anchor.number,blockHash:snapshot.anchor.hash,watchId,fresh:!!fresh,
            previous:previousAllowance(item.token,item.spender,previous?.items.find(entry=>entry.kind==='erc20'&&
              entry.token===item.token&&entry.spender===item.spender&&(entry.state==='zero'||entry.state==='positive'))?.allowanceRaw),
          })} targets={{record:`${refs}-item-${index}`,guidance:`${refs}-guide-${index}`,comparison:refs+'-previous'}} />}
        </li>)}</ul>
        <p className="text-subtle">Bounded reviewed contracts only. Permit2 is not covered. No signing or revocation is performed.</p>
      </details>
    </>}
  </section>;
}

function RemediationGuide({guidance}:{guidance:ReturnType<typeof evmRemediation>}) {
  return <div className="mt-1 text-xs text-subtle">
    <p>{guidance.message}</p>
    {guidance.href && <a className="inline-flex min-h-8 items-center underline underline-offset-4"
      href={guidance.href} target="_blank" rel="noopener noreferrer">External revocation guide</a>}
  </div>;
}
