import { createHash } from 'node:crypto';
import { AccountRole, address, createNoopSigner, getAddressDecoder, isOffCurveAddress, isSignature, isSome } from '@solana/kit';
import { AccountState, getRevokeInstruction, getTokenDecoder, getTokenSize, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { validSolanaAddress } from '../monitoring/chains/solana/wallet-state.js';

const chain = 'solana:localnet';
const system = '11111111111111111111111111111111';
const loader = 'BPFLoader2111111111111111111111111111111111';
const upgradeableLoader = 'BPFLoaderUpgradeab1e11111111111111111111111';
const publicGenesis = new Set(['5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG','4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY']);
const lifetimeMs = 60_000;
const instructionVersion = 'local-spl-revoke-v1';

export type SplRevokeScope = {
  chain:string;owner:string;account:string;mint:string;delegate:string;delegatedRaw:string;observedSlot:number;
};
type WalletContext = {chain:string;signer:string};
export type LocalSplPolicy = {genesis:string;programSha256:string;programData?:string};
export type ReadSplState = (accounts:readonly [string,string,string,...string[]], minimumSlot:number) => Promise<unknown>;
type Instruction = {programAddress:string;accounts:{address:string;role:number}[];data:number[]};

const positiveU64 = (value:unknown):value is string =>
  typeof value==='string' && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value)<(1n<<64n);
const safeInteger = (value:unknown):value is number => typeof value==='number' && Number.isSafeInteger(value) && value>=0;
const record = (value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const exactFields = (value:Record<string,unknown>,fields:string[]) =>
  Reflect.ownKeys(value).length===fields.length && fields.every(field=>Object.hasOwn(value,field));
const digest = (value:Buffer|string) => createHash('sha256').update(value).digest('hex');
function validScope(scope:SplRevokeScope,wallet:WalletContext) {
  if (scope.chain!==chain || wallet.chain!==chain || wallet.signer!==scope.owner ||
      ![scope.owner,scope.account,scope.mint,scope.delegate].every(validSolanaAddress) ||
      new Set([scope.owner,scope.account,scope.mint,TOKEN_PROGRAM_ADDRESS,system]).size!==5 ||
      scope.delegate===scope.owner || scope.delegate===system || !safeInteger(scope.observedSlot) || !positiveU64(scope.delegatedRaw)) return false;
  return !isOffCurveAddress(address(scope.owner));
}
export function validLocalSplPolicy(policy:LocalSplPolicy) {
  return validSolanaAddress(policy.genesis) && !publicGenesis.has(policy.genesis) && /^[a-f0-9]{64}$/.test(policy.programSha256) &&
    (policy.programData===undefined || validSolanaAddress(policy.programData) && policy.programData!==TOKEN_PROGRAM_ADDRESS);
}
function bytesOf(value:unknown,owner:string,executable:boolean,max:number) {
  if (!record(value) || value.owner!==owner || value.executable!==executable ||
      !Array.isArray(value.data) || value.data.length!==2 || value.data[1]!=='base64' ||
      typeof value.data[0]!=='string' || value.data[0].length>Math.ceil(max/3)*4) return null;
  const bytes = Buffer.from(value.data[0],'base64');
  return bytes.length<=max && bytes.toString('base64')===value.data[0] ? bytes : null;
}

export function validateSplRevokeInstruction(instructions:unknown,scope:Pick<SplRevokeScope,'owner'|'account'>) {
  if (!Array.isArray(instructions) || instructions.length!==1) return false;
  const ix:unknown=instructions[0];
  if (!record(ix) || !exactFields(ix,['programAddress','accounts','data']) || ix.programAddress!==TOKEN_PROGRAM_ADDRESS ||
      !Array.isArray(ix.data) || ix.data.length!==1 || ix.data[0]!==5 ||
      !Array.isArray(ix.accounts) || ix.accounts.length!==2) return false;
  const accounts=ix.accounts;
  return [[scope.account,AccountRole.WRITABLE],[scope.owner,AccountRole.READONLY_SIGNER]].every(([expected,role],index)=>{
    const meta:unknown=accounts[index];
    return record(meta) && exactFields(meta,['address','role']) && meta.address===expected && meta.role===role;
  });
}

function stateAccounts(scope:SplRevokeScope,policy:LocalSplPolicy):readonly [string,string,string,...string[]] {
  return [scope.account,scope.owner,TOKEN_PROGRAM_ADDRESS,...(policy.programData ? [policy.programData] : [])];
}

function reviewedProgram(program:unknown,deployment:unknown,policy:LocalSplPolicy) {
  if (!policy.programData) {
    const code=bytesOf(program,loader,true,512*1024);
    return !!code?.length && digest(code)===policy.programSha256;
  }
  const pointer=bytesOf(program,upgradeableLoader,true,36);
  const data=bytesOf(deployment,upgradeableLoader,false,512*1024);
  // The loader reserves 45 bytes for ProgramData metadata even when authority is None.
  return pointer?.length===36 && pointer.readUInt32LE(0)===2 &&
    getAddressDecoder().decode(pointer.subarray(4))===policy.programData && !!data && data.length>45 &&
    data.readUInt32LE(0)===3 && data[12]===0 && digest(data.subarray(45))===policy.programSha256;
}

function parseState(raw:unknown,scope:SplRevokeScope,policy:LocalSplPolicy,minimumSlot:number) {
  if (!record(raw) || raw.genesis!==policy.genesis || !safeInteger(raw.slot) || raw.slot<minimumSlot ||
      !Array.isArray(raw.accounts) || raw.accounts.length!==stateAccounts(scope,policy).length) return null;
  const [account,owner,program,deployment]=raw.accounts;
  const token=bytesOf(account,TOKEN_PROGRAM_ADDRESS,false,getTokenSize());
  const wallet=bytesOf(owner,system,false,0);
  if (!wallet || !reviewedProgram(program,deployment,policy) || token?.length!==getTokenSize() ||
      [72,109,129].some(offset=>token.readUInt32LE(offset)>1)) return null;
  const decoded=getTokenDecoder().decode(token);
  if (decoded.owner!==scope.owner || decoded.mint!==scope.mint || decoded.state!==AccountState.Initialized || isSome(decoded.isNative)) return null;
  return {slot:raw.slot,delegate:isSome(decoded.delegate) ? decoded.delegate.value : null,delegatedRaw:decoded.delegatedAmount.toString()};
}

function cloneScope({chain,owner,account,mint,delegate,delegatedRaw,observedSlot}:SplRevokeScope) {
  return {chain,owner,account,mint,delegate,delegatedRaw,observedSlot};
}

export async function prepareSplRevoke(input:SplRevokeScope,wallet:WalletContext,policy:LocalSplPolicy,
  readFinalized:ReadSplState,clock=Date.now) {
  const scope=cloneScope(input);
  if (!validScope(scope,wallet) || !validLocalSplPolicy(policy)) return {outcome:'manual_review',reason:'unsupported_scope'} as const;
  const lockedPolicy={genesis:policy.genesis,programSha256:policy.programSha256,programData:policy.programData};
  const start=clock();
  try {
    const raw=await readFinalized(stateAccounts(scope,lockedPolicy),scope.observedSlot);
    const issuedAt=clock();
    if (!safeInteger(start) || !safeInteger(issuedAt) || issuedAt<start || issuedAt-start>10_000) {
      return {outcome:'unavailable',reason:'fresh_read_expired'} as const;
    }
    const state=parseState(raw,scope,lockedPolicy,scope.observedSlot);
    if (!state || state.delegate!==scope.delegate || state.delegatedRaw!==scope.delegatedRaw) {
      return {outcome:'manual_review',reason:'permission_or_program_changed'} as const;
    }
    const built=getRevokeInstruction({source:address(scope.account),owner:createNoopSigner(address(scope.owner))});
    const instruction:Instruction={programAddress:built.programAddress,
      accounts:built.accounts.map(({address,role})=>({address,role})),data:Array.from(built.data)};
    const instructions=[instruction];
    if (!validateSplRevokeInstruction(instructions,scope)) return {outcome:'unavailable',reason:'invalid_instruction'} as const;
    return {outcome:'prepared',action:{version:instructionVersion,scope,slot:state.slot,...lockedPolicy,
      issuedAt,expiresAt:issuedAt+lifetimeMs,instructions}} as const;
  } catch {return {outcome:'unavailable',reason:'finalized_read_unavailable'} as const;}
}

export type PreparedSplRevoke = Extract<Awaited<ReturnType<typeof prepareSplRevoke>>,{outcome:'prepared'}>['action'];

export function splRevokeIsHandoffReady(action:PreparedSplRevoke,wallet:WalletContext,policy:LocalSplPolicy,now:number) {
  return action.version===instructionVersion && validScope(action.scope,wallet) && validLocalSplPolicy(policy) &&
    action.genesis===policy.genesis && action.programSha256===policy.programSha256 &&
    action.programData===policy.programData &&
    safeInteger(now) && safeInteger(action.issuedAt) && action.expiresAt-action.issuedAt===lifetimeMs &&
    now>=action.issuedAt && now<action.expiresAt && safeInteger(action.slot) && action.slot>=action.scope.observedSlot &&
    validateSplRevokeInstruction(action.instructions,action.scope);
}

export async function verifySplRevoke(action:PreparedSplRevoke, signature:string, policy:LocalSplPolicy,
  readReceipt:(signature:string)=>Promise<unknown>,readFinalized:ReadSplState,expectedMessageSha256?:string) {
  const scope=cloneScope(action.scope);
  if (!splRevokeIsHandoffReady(action,{chain,signer:scope.owner},policy,action.issuedAt) ||
      typeof signature!=='string' || signature.length>88 || !isSignature(signature)) return {outcome:'unavailable'} as const;
  try {
    const receipt=await readReceipt(signature);
    if (!record(receipt) || receipt.genesis!==policy.genesis || receipt.signature!==signature) return {outcome:'unavailable'} as const;
    if (receipt.status==='pending') return {outcome:'pending'} as const;
    if ((receipt.status!=='finalized' && receipt.status!=='reverted') || !safeInteger(receipt.slot) ||
        receipt.slot<action.slot || receipt.signer!==scope.owner ||
        (expectedMessageSha256!==undefined && receipt.messageSha256!==expectedMessageSha256) ||
        !validateSplRevokeInstruction(receipt.instructions,scope)) return {outcome:'unavailable'} as const;
    if (receipt.status==='reverted') return {outcome:'reverted'} as const;
    const raw=await readFinalized(stateAccounts(scope,policy),receipt.slot);
    const state=parseState(raw,scope,policy,receipt.slot);
    if (!state) return {outcome:'unavailable'} as const;
    if (state.delegate===null && state.delegatedRaw==='0') return {outcome:'scoped_delegate_cleared',slot:state.slot} as const;
    return {outcome:'not_cleared',slot:state.slot} as const;
  } catch {return {outcome:'unavailable'} as const;}
}
