import { encodeFunctionData, keccak256, parseAbi, toHex } from 'viem';
import { boundedRpcJson } from '../../../routes/sigil/evidence-rpc.js';
import { EVM_APPROVAL_TOPIC, EVM_OPERATOR_TOPIC, evmAddress, evmQuantity, evmWord, ownerTopic, type DiscoveryCursor } from './permission-candidates.js';
import { NFT_INTERFACES, type NftInterfaceId } from './nft-rights.js';

const endpoint = 'https://ethereum.publicnode.com';
const maxAttempts = 24;
const maxAgeSeconds = 2700;
const implementationSlot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const erc20Abi = parseAbi([
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address owner) view returns (uint256)',
]);
const nftAbi = parseAbi([
  'function supportsInterface(bytes4 interfaceId) view returns (bool)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getApproved(uint256 tokenId) view returns (address)',
  'function isApprovedForAll(address owner, address operator) view returns (bool)',
]);
function uintTokenId(value:string) {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,77})$/.test(value) || BigInt(value)>=(1n<<256n))
    throw new Error('invalid_nft_token_id');
  return BigInt(value);
}
type Anchor = {number: bigint; hash: `0x${string}`; timestamp: number};
type Method = 'eth_chainId'|'eth_getBlockByNumber'|'eth_getLogs'|'eth_getCode'|'eth_getStorageAt'|'eth_call';
type Options = {transport?: typeof fetch; signal?: AbortSignal; clock?: () => number};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const normalized = <T extends `0x${string}`>(value: T) => value.toLowerCase() as T;
function parseHeader(result: unknown, now: number, maxAge = maxAgeSeconds): Anchor {
  if (!record(result) || !evmWord(result.hash) || /^0x0+$/.test(result.hash)) throw new Error('permission_block_unavailable');
  const number=evmQuantity(result.number), time=evmQuantity(result.timestamp);
  const age=time === null ? Number.NaN : Math.floor(now/1000)-Number(time);
  if (number === null || !Number.isSafeInteger(age) || age < -60 || age > maxAge) throw new Error('permission_block_stale');
  return {number,hash:normalized(result.hash),timestamp:Number(time)};
}

export function createPermissionRpc(wallet: string, {transport = fetch, signal, clock = Date.now}: Options = {}) {
  if (!evmAddress(wallet) || /^0x0+$/.test(wallet)) throw new Error('invalid_permission_wallet');
  const owner = normalized(wallet);
  const deadline = AbortSignal.timeout(20_000);
  let attempts = 0;
  let anchor: Anchor | null = null;
  let started = false;
  let invalidated = false;
  async function send(method: Method, params: unknown[], finishing = false) {
    if (deadline.aborted || signal?.aborted || invalidated || attempts >= maxAttempts-(finishing ? 0 : 1)) throw new Error('permission_rpc_budget');
    const id = ++attempts;
    const response = await transport(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id,method,params}),
      signal:AbortSignal.any([deadline,AbortSignal.timeout(6000),...(signal ? [signal] : [])]),
    });
    const payload = await boundedRpcJson(response);
    if (!record(payload) || payload.jsonrpc !== '2.0' || payload.id !== id || Object.hasOwn(payload,'error') ||
        !Object.hasOwn(payload,'result')) throw new Error('permission_rpc_unavailable');
    return payload.result;
  }
  function verified() {
    if (!anchor || invalidated) throw new Error('permission_block_not_verified');
    return anchor;
  }
  function pinned() {return {blockHash:verified().hash,requireCanonical:true};}
  async function readTokenWord(token: string, data: `0x${string}`) {
    if (!evmAddress(token)) throw new Error('invalid_permission_token');
    const raw = await send('eth_call',[{to:normalized(token),data,gas:'0x493e0'},pinned()]);
    if (!evmWord(raw)) throw new Error('invalid_permission_response');
    return normalized(raw);
  }
  async function readCode(token: string) {
    if (!evmAddress(token)) throw new Error('invalid_permission_token');
    const raw = await send('eth_getCode',[normalized(token),pinned()]);
    if (typeof raw !== 'string' || raw.length>49154 || !/^0x(?:[0-9a-f]{2})*$/i.test(raw)) throw new Error('invalid_permission_code');
    return normalized(raw as `0x${string}`);
  }
  return {
    get attempts() {return attempts;},
    async pin(cursor?: DiscoveryCursor) {
      if (started) throw new Error('permission_pin_already_started');
      started = true;
      if (await send('eth_chainId',[]) !== '0x1') throw new Error('permission_chain_mismatch');
      const finalized = parseHeader(await send('eth_getBlockByNumber',['finalized',false]),clock());
      if (cursor) {
        if (cursor.wallet !== owner || !evmWord(cursor.anchorHash) ||
            typeof cursor.anchorNumber !== 'string' || !/^(?:0|[1-9][0-9]{0,19})$/.test(cursor.anchorNumber)) {
          throw new Error('invalid_permission_cursor');
        }
        const height = BigInt(cursor.anchorNumber);
        if (height>finalized.number) throw new Error('permission_cursor_not_finalized');
        const original = height===finalized.number ? finalized
          : parseHeader(await send('eth_getBlockByNumber',[toHex(height),false]),clock());
        if (original.number!==height || original.hash!==cursor.anchorHash) throw new Error('permission_cursor_not_canonical');
        anchor = original;
      } else anchor = finalized;
      return {...anchor};
    },
    async readLogs(from: bigint,to: bigint) {
      const {number} = verified();
      if (typeof from !== 'bigint' || typeof to !== 'bigint' || from<0n || to<from || to>number || to-from>=512n) {
        throw new Error('invalid_permission_window');
      }
      return send('eth_getLogs',[{fromBlock:toHex(from),toBlock:toHex(to),topics:[[EVM_APPROVAL_TOPIC,EVM_OPERATOR_TOPIC],ownerTopic(owner)]}]);
    },
    readCode,
    async readCodeHash(address: string) {return keccak256(await readCode(address));},
    async readImplementationWord(address: string) {
      if (!evmAddress(address)) throw new Error('invalid_permission_address');
      const raw = await send('eth_getStorageAt',[normalized(address),implementationSlot,pinned()]);
      if (!evmWord(raw)) throw new Error('invalid_implementation_word');
      return normalized(raw);
    },
    async readAllowance(token: string, spender: string) {
      if (!evmAddress(spender)) throw new Error('invalid_permission_spender');
      return readTokenWord(token,encodeFunctionData({abi:erc20Abi,functionName:'allowance',args:[owner,normalized(spender)]}));
    },
    async readBalance(token: string) {
      return readTokenWord(token,encodeFunctionData({abi:erc20Abi,functionName:'balanceOf',args:[owner]}));
    },
    async readNftInterface(token:string,id:NftInterfaceId) {
      if (!NFT_INTERFACES.includes(id)) throw new Error('unknown_nft_interface');
      return readTokenWord(token,encodeFunctionData({abi:nftAbi,functionName:'supportsInterface',args:[id]}));
    },
    async readNftOwner(token:string,id:string) {
      return readTokenWord(token,encodeFunctionData({abi:nftAbi,functionName:'ownerOf',args:[uintTokenId(id)]}));
    },
    async readNftApproved(token:string,id:string) {
      return readTokenWord(token,encodeFunctionData({abi:nftAbi,functionName:'getApproved',args:[uintTokenId(id)]}));
    },
    async readNftOperator(token:string,operator:string) {
      if (!evmAddress(operator)) throw new Error('invalid_nft_operator');
      return readTokenWord(token,encodeFunctionData({abi:nftAbi,functionName:'isApprovedForAll',args:[owner,normalized(operator)]}));
    },
    async stillCanonical() {
      try {
        const selected = verified();
        const current = parseHeader(await send('eth_getBlockByNumber',[toHex(selected.number),false],true),clock());
        if (current.number===selected.number && current.hash===selected.hash && current.timestamp===selected.timestamp) return true;
      } catch {/* Do not release current evidence on a missing canonicality check. */}
      invalidated = true;
      return false;
    },
    async checkPriorAnchor(prior:{blockNumber:string;blockHash:string;timestamp:number}) {
      try {
        const selected = verified();
        if (!/^(?:0|[1-9][0-9]{0,19})$/.test(prior.blockNumber) || !evmWord(prior.blockHash)) return false;
        const number = BigInt(prior.blockNumber);
        if (number>selected.number) return false;
        const header = number===selected.number ? selected
          : parseHeader(await send('eth_getBlockByNumber',[toHex(number),false]),clock(),Infinity);
        return number===header.number && prior.blockHash===header.hash && prior.timestamp===header.timestamp;
      } catch {return false;}
    },
    async readFinalizedHeader(number:bigint) {
      const selected = verified();
      if (number<0n || number>selected.number) throw new Error('permission_block_outside_finality');
      if (number===selected.number) return {...selected};
      const header = parseHeader(await send('eth_getBlockByNumber',[toHex(number),false]),clock(),Infinity);
      if (header.number!==number || header.timestamp>selected.timestamp) throw new Error('permission_block_inconsistent');
      return header;
    },
  };
}
