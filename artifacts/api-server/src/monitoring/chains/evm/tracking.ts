import {evmAddress,evmWord,keyOf,readPermissionWindow,type DiscoveryWindow,type PermissionCandidate} from './permission-candidates.js';
import type {createPermissionRpc} from './permission-rpc.js';

type Reader = ReturnType<typeof createPermissionRpc>;
type Anchor = Awaited<ReturnType<Reader['pin']>>;
type Checkpoint = {blockNumber:string;blockHash:string;timestamp:number};
export type Tracking = {checkpoint:Checkpoint|null;candidates:PermissionCandidate[];truncated:boolean};
const trackedLimit = 64;

const boundedInteger = (value:unknown):value is string => typeof value==='string' && /^(?:0|[1-9][0-9]{0,19})$/.test(value);
function validTracking(prior:Tracking) {
  const tip = prior?.checkpoint;
  return !!prior && (tip===null || (boundedInteger(tip?.blockNumber) && evmWord(tip.blockHash) &&
    Number.isSafeInteger(tip.timestamp))) && typeof prior.truncated==='boolean' && Array.isArray(prior.candidates) &&
    prior.candidates.length<=trackedLimit && prior.candidates.every(item=>item && evmAddress(item.token) &&
      boundedInteger(item.observedBlock) && boundedInteger(item.observedLog) && evmWord(item.observedTx) &&
      !!tip && BigInt(item.observedBlock)<=BigInt(tip.blockNumber) &&
      ((item.kind==='erc20' || item.kind==='nft_operator') ? evmAddress(item.spender)
        : item.kind==='erc721_token' && typeof item.tokenId==='string' && /^(?:0|[1-9][0-9]{0,77})$/.test(item.tokenId) && BigInt(item.tokenId)<(1n<<256n)));
}

export async function trackPermissionCandidates(wallet:string,anchor:Anchor,
  reader:Pick<Reader,'readLogs'|'readFinalizedHeader'|'checkPriorAnchor'>,prior:Tracking|null,
  prioritize?: (a:PermissionCandidate,b:PermissionCandidate)=>number) {
  if (prior && !validTracking(prior)) throw new Error('tracking_state_invalid');
  if (prior?.checkpoint && !await reader.checkPriorAnchor(prior.checkpoint)) throw new Error('tracking_anchor_unavailable');
  const candidates = new Map((prior?.candidates ?? []).map(item=>[keyOf(item),item]));
  const windows:DiscoveryWindow[] = [];
  const bootstrap = anchor.number>=2047n ? anchor.number-2047n : 0n;
  let through = prior?.checkpoint ? BigInt(prior.checkpoint.blockNumber) : bootstrap-1n;
  if (through>anchor.number) throw new Error('tracking_anchor_unavailable');
  for (let i=0;i<4 && through<anchor.number;i++) {
    const from = through+1n;
    const to = from+511n < anchor.number ? from+511n : anchor.number;
    const page = await readPermissionWindow(wallet,anchor,from,to,reader.readLogs);
    windows.push({from:from.toString(),to:to.toString(),status:page.coverage,...(page.reason ? {reason:page.reason} : {})});
    if (page.coverage!=='bounded') break;
    for (const item of page.candidates) candidates.set(keyOf(item),item);
    through = to;
  }
  const frontier = through===anchor.number ? anchor
    : prior?.checkpoint?.blockNumber===through.toString() ? null
    : through>=0n ? await reader.readFinalizedHeader(through) : null;
  const checkpoint = frontier ? {blockNumber:frontier.number.toString(),blockHash:frontier.hash,timestamp:frontier.timestamp}
    : prior?.checkpoint ?? null;
  const tracked = [...candidates.values()].sort(prioritize);
  const truncated = prior?.truncated===true || tracked.length>trackedLimit;
  const coverage = windows.length>0 && windows.every(w=>w.status==='unavailable') ? 'unavailable' as const
    : through<anchor.number || truncated ? 'partial' as const : 'bounded' as const;
  return {found:{coverage,windows,candidates:tracked,next:null},tracking:{checkpoint,candidates:tracked.slice(0,trackedLimit),truncated}};
}
