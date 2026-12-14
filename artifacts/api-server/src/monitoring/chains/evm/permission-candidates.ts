import { keccak256, toHex } from 'viem';

export const EVM_APPROVAL_TOPIC = keccak256(toHex('Approval(address,address,uint256)'));
export const EVM_OPERATOR_TOPIC = keccak256(toHex('ApprovalForAll(address,address,bool)'));
const emptyData = '0x';
const zeroAddress = '0x' + '0'.repeat(40);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const evmAddress = (value: unknown): value is `0x${string}` => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value);
export const evmWord = (value: unknown): value is `0x${string}` => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value);
export function evmQuantity(value: unknown): bigint | null {
  return typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/i.test(value) ? BigInt(value) : null;
}
const topicOwner = (value: unknown) => evmWord(value) && /^0x0{24}/i.test(value) ? '0x' + value.slice(26).toLowerCase() : null;
export const ownerTopic = (wallet: `0x${string}`) => '0x' + wallet.slice(2).toLowerCase().padStart(64,'0');

type Identity = {kind: 'erc20' | 'nft_operator'; token: string; spender: string} |
  {kind: 'erc721_token'; token: string; tokenId: string};
export type PermissionCandidate = Identity & {observedBlock: string; observedTx: string; observedLog: string};
export type DiscoveryAnchor = {number: bigint; hash: string};
export type DiscoveryCursor = {wallet: string; anchorHash: string; anchorNumber: string; nextTo: string};
type Page = {coverage: 'bounded' | 'partial' | 'unavailable'; reason?: 'page_cap' | 'invalid_page' | 'conflicting_logs' | 'provider_unavailable'; candidates: PermissionCandidate[]};
export type DiscoveryWindow = {from:string;to:string;status:Page['coverage'];reason?:Page['reason']};
type Log = {block: bigint; blockHash: string; txIndex: bigint; txHash: string; log: bigint; data: string;
  counterpart: string; identity: Identity};
export const keyOf = (item: Identity) => `${item.kind}:${item.token}:${item.kind === 'erc721_token' ? item.tokenId : item.spender}`;

function decodeLog(item: unknown, wallet: string, from: bigint, to: bigint): Log | null {
  if (!record(item) || !evmAddress(item.address) || item.address.toLowerCase() === zeroAddress ||
      !evmWord(item.blockHash) || !evmWord(item.transactionHash) || item.removed !== false ||
      !Array.isArray(item.topics) || item.topics.length < 3 || item.topics.length > 4 ||
      !item.topics.every(evmWord)) return null;
  const [signature,owner,spenderTopic,tokenId] = item.topics.map(value=>value.toLowerCase());
  const counterpart = topicOwner(spenderTopic);
  const block = evmQuantity(item.blockNumber), txIndex = evmQuantity(item.transactionIndex), log = evmQuantity(item.logIndex);
  if (topicOwner(owner) !== wallet || !counterpart || block === null || block < from || block > to || txIndex === null || log === null) return null;
  const token = item.address.toLowerCase();
  let identity: Identity;
  if (signature === EVM_APPROVAL_TOPIC && item.topics.length === 3 && evmWord(item.data)) {
    identity = {kind:'erc20',token,spender:counterpart};
  } else if (signature === EVM_APPROVAL_TOPIC && item.topics.length === 4 && item.data === emptyData) {
    identity = {kind:'erc721_token',token,tokenId:BigInt(tokenId).toString()};
  } else if (signature === EVM_OPERATOR_TOPIC && item.topics.length === 3 && evmWord(item.data) && BigInt(item.data) <= 1n) {
    identity = {kind:'nft_operator',token,spender:counterpart};
  } else return null;
  return {block,blockHash:item.blockHash.toLowerCase(),txIndex,txHash:item.transactionHash.toLowerCase(),log,
    data:item.data.toLowerCase(),counterpart,identity};
}

export function parsePermissionCandidates(value: unknown, wallet: string, window: {from: bigint; to: bigint; limit: number}): Page {
  const reject = (reason: 'invalid_page' | 'conflicting_logs'): Page => ({coverage:'unavailable',reason,candidates:[]});
  const {from,to,limit} = window;
  if (!evmAddress(wallet) || wallet.toLowerCase() === zeroAddress || typeof from !== 'bigint' || typeof to !== 'bigint' ||
      from < 0n || to < from || !Number.isInteger(limit) || limit < 1 || limit > 200 ||
      !Array.isArray(value) || value.length > limit) return reject('invalid_page');
  const logs: Log[] = [];
  for (const raw of value) {
    const item = decodeLog(raw,wallet.toLowerCase(),from,to);
    if (!item) return reject('invalid_page');
    logs.push(item);
  }
  logs.sort((a,b)=>a.block !== b.block ? a.block < b.block ? -1 : 1 : a.log === b.log ? 0 : a.log < b.log ? -1 : 1);
  const candidates = new Map<string,PermissionCandidate>();
  const transactions = new Map<string,string>();
  let prior: Log | undefined;
  for (const item of logs) {
    const key = keyOf(item.identity);
    const location = `${item.block}:${item.txIndex}`;
    const knownLocation = transactions.get(item.txHash);
    if (knownLocation !== undefined && knownLocation !== location) return reject('conflicting_logs');
    transactions.set(item.txHash,location);
    if (prior?.block === item.block) {
      if (item.blockHash !== prior.blockHash || item.txIndex < prior.txIndex ||
          (item.txIndex === prior.txIndex && item.txHash !== prior.txHash)) return reject('conflicting_logs');
      if (item.log === prior.log) {
        if (item.txHash !== prior.txHash || item.txIndex !== prior.txIndex || keyOf(prior.identity) !== key ||
            item.data !== prior.data || item.counterpart !== prior.counterpart) return reject('conflicting_logs');
        continue;
      }
    }
    prior = item;
    candidates.set(key,{...item.identity,observedBlock:item.block.toString(),observedTx:item.txHash,observedLog:item.log.toString()});
  }
  return value.length === limit ? {coverage:'partial',reason:'page_cap',candidates:[...candidates.values()]}
    : {coverage:'bounded',candidates:[...candidates.values()]};
}

export async function readPermissionWindow(wallet:string,anchor:DiscoveryAnchor,from:bigint,to:bigint,
  readLogs:(from:bigint,to:bigint)=>Promise<unknown>):Promise<Page> {
  try {
    const raw = await readLogs(from,to);
    if (Array.isArray(raw) && raw.length<=200 && raw.some(row=>record(row) &&
      evmQuantity(row.blockNumber)===anchor.number && (!evmWord(row.blockHash) || row.blockHash.toLowerCase()!==anchor.hash.toLowerCase()))) {
      return {coverage:'unavailable',reason:'conflicting_logs',candidates:[]};
    }
    return parsePermissionCandidates(raw,wallet,{from,to,limit:200});
  } catch {return {coverage:'unavailable',reason:'provider_unavailable',candidates:[]};}
}

export async function discoverPermissionCandidates(wallet: string, anchor: DiscoveryAnchor,
  readLogs: (from: bigint, to: bigint) => Promise<unknown>, cursor?: DiscoveryCursor) {
  if (!evmAddress(wallet) || wallet.toLowerCase() === zeroAddress || !evmWord(anchor.hash) ||
      typeof anchor.number !== 'bigint' || anchor.number < 0n || anchor.number > 0xffffffffffffffffn) throw new Error('invalid_permission_scope');
  const owner = wallet.toLowerCase();
  const hash = anchor.hash.toLowerCase();
  let end = anchor.number;
  if (cursor) {
    if (cursor.wallet !== owner || cursor.anchorHash !== hash || cursor.anchorNumber !== anchor.number.toString() ||
        typeof cursor.nextTo !== 'string' || !/^(?:0|[1-9][0-9]{0,19})$/.test(cursor.nextTo)) throw new Error('invalid_permission_cursor');
    end = BigInt(cursor.nextTo);
    if (end >= anchor.number || (anchor.number - end) % 512n !== 0n) throw new Error('invalid_permission_cursor');
  }
  const windows: DiscoveryWindow[] = [];
  const candidates = new Map<string,PermissionCandidate>();
  for (let i=0;i<4 && end>=0n;i++) {
    const from = end >= 511n ? end-511n : 0n;
    const page = await readPermissionWindow(owner,anchor,from,end,readLogs);
    windows.push({from:from.toString(),to:end.toString(),status:page.coverage,...(page.reason ? {reason:page.reason} : {})});
    for (const candidate of page.candidates) {
      const key = keyOf(candidate);
      if (!candidates.has(key)) candidates.set(key,candidate);
    }
    end = from-1n;
  }
  return {
    coverage: windows.every(w=>w.status==='unavailable') ? 'unavailable' as const
      : windows.some(w=>w.status!=='bounded') ? 'partial' as const : 'bounded' as const,
    windows,
    candidates: [...candidates.values()],
    next: end>=0n ? {wallet:owner,anchorHash:hash,anchorNumber:anchor.number.toString(),nextTo:end.toString()} : null,
  };
}
