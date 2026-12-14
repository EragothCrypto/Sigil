import { createReviewedErc20Verifier, readErc20Permissions, WETH_MAINNET } from './erc20-rights.js';
import { discoverPermissionCandidates, evmAddress, type DiscoveryCursor, type PermissionCandidate } from './permission-candidates.js';
import { createPermissionRpc } from './permission-rpc.js';
import { createReviewedNftVerifier, ENS_NAME_WRAPPER, readNftPermissions, UNISWAP_V3_NFT } from './nft-rights.js';
import { AAVE_V3_POOL,compareProxyObservations,observeProxyImplementation,readSushiAllowance,type ProxyObservation } from './sourced-evidence.js';
import { trackPermissionCandidates,type Tracking } from './tracking.js';

type Request = {wallet: string; chain: string};
type Reader = ReturnType<typeof createPermissionRpc>;
type Discovery = Awaited<ReturnType<typeof discoverPermissionCandidates>>;
type Status = 'review' | 'no_match' | 'partial' | 'unavailable' | 'unsupported';
const itemLimit = 64;
export type ScanHistory = {tracking:Tracking|null;proxyBaseline:ProxyObservation|null};

const capabilities = Object.freeze({erc20: [WETH_MAINNET],erc721:[UNISWAP_V3_NFT],erc1155:[ENS_NAME_WRAPPER],permit2:'unsupported'} as const);

function firstReviewable(a: PermissionCandidate,b: PermissionCandidate) {
  const score = (c: PermissionCandidate) => (c.kind === 'erc20' && c.token === WETH_MAINNET) ||
    (c.kind!=='erc20' && (c.token===UNISWAP_V3_NFT || c.token===ENS_NAME_WRAPPER)) ? 1 : 0;
  const difference = score(b)-score(a);
  if (difference) return difference;
  const block = BigInt(b.observedBlock)-BigInt(a.observedBlock);
  const sequence = block || BigInt(b.observedLog)-BigInt(a.observedLog);
  return sequence>0n ? 1 : sequence<0n ? -1 : 0;
}

export async function assembleEvmPermissionReport(request: Request, reader: Reader,
  {cursor, history, verifiedErc20} : {cursor?: DiscoveryCursor;history?:ScanHistory;verifiedErc20?: (reader: Reader,token:string)=>Promise<boolean>} = {}) {
  if (!evmAddress(request.wallet) || /^0x0+$/.test(request.wallet)) throw new Error('invalid_permission_wallet');
  const scope = {version:'evm-permissions-v2' as const, wallet:request.wallet.toLowerCase(), chain:request.chain,capabilities};
  const noEvidence = (status: Status,reason:string) => ({...scope,status,reason,anchor:null,discovery:null,items:[],incident:null,tracking:null,proxy:null,proxyBaseline:null});
  if (request.chain!=='eip155:1') return noEvidence('unsupported','chain_scope_unsupported');
  let anchor: Awaited<ReturnType<Reader['pin']>>;
  if (cursor && history) throw new Error('conflicting_discovery_modes');
  try {anchor = await reader.pin(cursor);}
  catch {return noEvidence('unavailable','pin_unavailable');}
  let found: Discovery;
  let tracking:Tracking|null = null;
  try {
    if (history) ({found,tracking} = await trackPermissionCandidates(scope.wallet,anchor,reader,history.tracking,firstReviewable));
    else found = await discoverPermissionCandidates(scope.wallet,anchor,reader.readLogs,cursor);
  } catch {return noEvidence('unavailable',history ? 'tracking_scope_unavailable' : 'discovery_scope_unavailable');}
  const entries = found.candidates.sort(firstReviewable).slice(0,itemLimit);
  const verify = verifiedErc20 ? (token:string)=>verifiedErc20(reader,token) : createReviewedErc20Verifier(reader.readCode);
  let wethCode: Promise<boolean>|undefined;
  const verifiedInterface = (token:string) => token===WETH_MAINNET ? (wethCode ??= verify(token)) : verify(token);
  const incident = await readSushiAllowance(reader,()=>verifiedInterface(WETH_MAINNET));
  const before = history?.proxyBaseline ?? null;
  let proxy = null;
  if (history && scope.wallet===AAVE_V3_POOL) {
    const observed = await observeProxyImplementation(scope.chain,scope.wallet,anchor,reader);
    const priorCanonical = !!(before && observed.observation && before.chain===scope.chain && before.address===scope.wallet &&
      await reader.checkPriorAnchor(before));
    proxy = {...observed,comparison:compareProxyObservations(before,observed.observation,priorCanonical)};
  }
  const rights = await readErc20Permissions(entries.filter(item=>item.kind==='erc20'),
    {verifiedInterface,readAllowance:reader.readAllowance,readBalance:reader.readBalance});
  const nft = await readNftPermissions(scope.wallet,entries,{
    verifiedInterface:createReviewedNftVerifier(reader.readCode,reader.readNftInterface),
    readNftOwner:reader.readNftOwner,readNftApproved:reader.readNftApproved,readNftOperator:reader.readNftOperator,
  });
  const items = [...rights.items,...nft.items];
  if (!await reader.stillCanonical().catch(()=>false)) return noEvidence('unavailable','anchor_unavailable');
  const discovery = {coverage:found.coverage,windows:found.windows,next:found.next,
    totalCandidates:found.candidates.length,omittedCandidates:found.candidates.length-entries.length};
  const status: Status = incident.outcome==='verified_match' || items.some(item=>item.state==='positive') ? 'review'
    : found.coverage === 'unavailable' ? 'unavailable'
    : found.coverage === 'partial' || incident.outcome==='unavailable' || discovery.omittedCandidates || items.some(item=>item.state!=='zero') ? 'partial' : 'no_match';
  return {...scope,status,reason:null,anchor:{number:anchor.number.toString(),hash:anchor.hash,timestamp:anchor.timestamp,finality:'finalized' as const},
    discovery,items,incident,tracking,proxy,proxyBaseline:proxy ? proxy.observation ?? before : null};
}

export function scanEvmPermissions(request: Request, {signal,cursor,transport,history}:
  {signal?: AbortSignal;cursor?: DiscoveryCursor;transport?: typeof fetch;history?:ScanHistory} = {}) {
  return assembleEvmPermissionReport(request,createPermissionRpc(request.wallet,{signal,transport}),{cursor,history});
}
