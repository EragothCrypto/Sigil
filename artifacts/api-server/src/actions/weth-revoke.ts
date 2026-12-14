import { encodeFunctionData, parseAbi } from 'viem';
import { WETH_MAINNET, WETH_RUNTIME } from '../monitoring/chains/evm/erc20-rights.js';
import { evmAddress, evmWord } from '../monitoring/chains/evm/permission-candidates.js';

const chain = 'eip155:31337';
const chainId = 31337;
const permit2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const version = 'local-weth-approve-zero-v1';
const lifetimeMs = 60_000;
const abi = parseAbi(['function approve(address spender, uint256 amount) returns (bool)']);
export type WethAnchor = {number:string;hash:string};
export type WethScope = {chain:string;owner:string;spender:string;token:string;allowanceRaw:string;observed:WethAnchor};
type WalletContext = {chain:string;signer:string};
export type WethPayload = {chainId:31337;from:string;to:string;value:'0x0';data:string};
type CheckedState = {genesis:string; anchor:WethAnchor; previousCanonical:boolean; wethCodeHash:string; ownerHasCode:boolean; allowance:string};
type Receipt = {genesis:string; hash:string; status:'pending'} |
  {genesis:string;hash:string;status:'finalized'|'reverted';anchor:WethAnchor;payload:WethPayload};
export type WethReader = {
  read(owner:string,spender:string,prior:WethAnchor):Promise<CheckedState>;
  receipt(hash:string):Promise<Receipt|null>;
};
const safeInteger = (v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
const nonzeroHash = (v:unknown):v is string => evmWord(v) && v===v.toLowerCase() && !/^0x0+$/.test(v);
const account = (v:unknown):v is `0x${string}` => evmAddress(v) && v===v.toLowerCase() && !/^0x0+$/.test(v);
function validAnchor(anchor:WethAnchor) {
  return !!anchor && typeof anchor.number==='string' && /^(?:0|[1-9][0-9]{0,19})$/.test(anchor.number) &&
    BigInt(anchor.number)<(1n<<64n) && nonzeroHash(anchor.hash);
}
function validScope(scope:WethScope,wallet:WalletContext) {
  return scope.chain===chain && wallet.chain===chain && wallet.signer===scope.owner && scope.token===WETH_MAINNET &&
    account(scope.owner) && account(scope.spender) && ![scope.owner,permit2,scope.token].includes(scope.spender) &&
    scope.owner!==scope.token && typeof scope.allowanceRaw==='string' && /^[1-9][0-9]{0,77}$/.test(scope.allowanceRaw) &&
    BigInt(scope.allowanceRaw)<(1n<<256n) && validAnchor(scope.observed);
}
export function validateWethPayload(value:unknown,scope:Pick<WethScope,'owner'|'spender'>):value is WethPayload {
  if (!value || typeof value!=='object' || Array.isArray(value) || !account(scope.owner) || !account(scope.spender)) return false;
  const raw=value as Record<string,unknown>;
  const keys=['chainId','from','to','value','data'];
  return Reflect.ownKeys(raw).length===keys.length && keys.every(key=>Object.hasOwn(raw,key)) &&
    raw.chainId===chainId && raw.from===scope.owner && raw.to===WETH_MAINNET && raw.value==='0x0' &&
    raw.data===`0x095ea7b3${scope.spender.slice(2).padStart(64,'0')}${'0'.repeat(64)}`;
}
function checkedState(state:CheckedState,prior:WethAnchor,genesis:string) {
  if (state.genesis!==genesis || state.previousCanonical!==true || state.ownerHasCode!==false ||
      state.wethCodeHash!==WETH_RUNTIME || !evmWord(state.allowance) || !validAnchor(state.anchor)) return false;
  const before=BigInt(prior.number), after=BigInt(state.anchor.number);
  return after>before ? state.anchor.hash!==prior.hash : after===before && state.anchor.hash===prior.hash;
}
function cloneScope({chain,owner,spender,token,allowanceRaw,observed}:WethScope) {
  return {chain,owner,spender,token,allowanceRaw,observed:{number:observed.number,hash:observed.hash}};
}
export async function prepareWethRevoke(input:WethScope,wallet:WalletContext,genesis:string,reader:WethReader,clock=Date.now) {
  if (!validScope(input,wallet) || !nonzeroHash(genesis)) return {outcome:'manual_review',reason:'unsupported_scope'} as const;
  const scope=cloneScope(input);
  const started=clock();
  try {
    const state=await reader.read(scope.owner,scope.spender,scope.observed);
    const issuedAt=clock();
    if (!safeInteger(issuedAt) || !safeInteger(started) || issuedAt<started || issuedAt-started>10_000) {
      return {outcome:'unavailable',reason:'fresh_read_expired'} as const;
    }
    if (!checkedState(state,scope.observed,genesis) || BigInt(state.allowance).toString()!==scope.allowanceRaw) {
      return {outcome:'manual_review',reason:'permission_or_code_changed'} as const;
    }
    const payload={chainId,from:scope.owner,to:WETH_MAINNET,value:'0x0',
      data:encodeFunctionData({abi,functionName:'approve',args:[scope.spender as `0x${string}`,0n]})};
    if (!validateWethPayload(payload,scope)) return {outcome:'unavailable',reason:'invalid_payload'} as const;
    return {outcome:'prepared',action:{version,genesis,scope,anchor:{...state.anchor},issuedAt,expiresAt:issuedAt+lifetimeMs,payload}} as const;
  } catch {return {outcome:'unavailable',reason:'finalized_read_unavailable'} as const;}
}
export type PreparedWethRevoke = Extract<Awaited<ReturnType<typeof prepareWethRevoke>>,{outcome:'prepared'}>['action'];
export function wethRevokeIsHandoffReady(action:PreparedWethRevoke,wallet:WalletContext,genesis:string,now:number) {
  return action.version===version && nonzeroHash(genesis) && action.genesis===genesis && validScope(action.scope,wallet) &&
    safeInteger(now) && safeInteger(action.issuedAt) && action.expiresAt-action.issuedAt===lifetimeMs &&
    now>=action.issuedAt && now<action.expiresAt && validAnchor(action.anchor) &&
    BigInt(action.anchor.number)>=BigInt(action.scope.observed.number) && validateWethPayload(action.payload,action.scope);
}
export async function verifyWethRevoke(action:PreparedWethRevoke,hash:string,genesis:string,reader:WethReader) {
  if (!nonzeroHash(hash) || !wethRevokeIsHandoffReady(action,{chain,signer:action.scope.owner},genesis,action.issuedAt)) {
    return {outcome:'unavailable'} as const;
  }
  const scope=cloneScope(action.scope);
  try {
    const receipt=await reader.receipt(hash);
    if (!receipt) return {outcome:'pending'} as const;
    if (receipt.genesis!==genesis || receipt.hash!==hash) return {outcome:'unavailable'} as const;
    if (receipt.status==='pending') return {outcome:'pending'} as const;
    if (!validateWethPayload(receipt.payload,scope) || !validAnchor(receipt.anchor) ||
        BigInt(receipt.anchor.number)<=BigInt(action.anchor.number)) return {outcome:'unavailable'} as const;
    if (receipt.status==='reverted') return {outcome:'reverted'} as const;
    if (receipt.status!=='finalized') return {outcome:'unavailable'} as const;
    const state=await reader.read(scope.owner,scope.spender,receipt.anchor);
    if (!checkedState(state,receipt.anchor,genesis)) return {outcome:'unavailable'} as const;
    return {outcome:BigInt(state.allowance)===0n ? 'scoped_allowance_cleared' : 'not_cleared',anchor:state.anchor} as const;
  } catch {return {outcome:'unavailable'} as const;}
}
