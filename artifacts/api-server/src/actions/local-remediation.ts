import { createHash,randomUUID } from 'node:crypto';
import { address,appendTransactionMessageInstructions,blockhash,compileTransaction,createTransactionMessage,
  getTransactionEncoder,isSignature,setTransactionMessageFeePayer,setTransactionMessageLifetimeUsingBlockhash,type AccountRole } from '@solana/kit';
import { evmWord } from '../monitoring/chains/evm/permission-candidates.js';
import { prepareSplRevoke,splRevokeIsHandoffReady,verifySplRevoke,type LocalSplPolicy,type PreparedSplRevoke,type ReadSplState,type SplRevokeScope } from './spl-revoke.js';
import { prepareWethRevoke,verifyWethRevoke,wethRevokeIsHandoffReady,type PreparedWethRevoke,type WethReader,type WethScope } from './weth-revoke.js';

type Wallet = {chain:string;signer:string};
type SplReader = {read:ReadSplState;receipt(signature:string):Promise<unknown>;
  latestBlockhash(minimumSlot:number):Promise<{blockhash:string;lastValidBlockHeight:number}>};
type Config = {kind:'spl';scope:SplRevokeScope;policy:LocalSplPolicy;reader:SplReader}
  | {kind:'weth';scope:WethScope;genesis:string;reader:WethReader};
type Candidate = {kind:'spl';action:PreparedSplRevoke}|{kind:'weth';action:PreparedWethRevoke};
type Session = Candidate & {id:string;stage:'review'|'wallet_requested';until:number;submission:string|null;messageSha256?:string};

function unsignedSpl(action:PreparedSplRevoke,lifetime:{blockhash:string;lastValidBlockHeight:number}) {
  const payer=address(action.scope.owner);
  const message=setTransactionMessageLifetimeUsingBlockhash({
    blockhash:blockhash(lifetime.blockhash),lastValidBlockHeight:BigInt(lifetime.lastValidBlockHeight),
  },setTransactionMessageFeePayer(payer,createTransactionMessage({version:'legacy'})));
  const instructions=action.instructions.map(ix=>({programAddress:address(ix.programAddress),
    accounts:ix.accounts.map(meta=>({address:address(meta.address),role:meta.role as AccountRole})),data:Uint8Array.from(ix.data)}));
  const tx=compileTransaction(appendTransactionMessageInstructions(instructions,message));
  if (Object.keys(tx.signatures).length!==1 || tx.signatures[payer]!==null) throw Error('local_spl_unexpected_signer');
  return {unsigned:Buffer.from(getTransactionEncoder().encode(tx)).toString('base64'),
    messageSha256:createHash('sha256').update(Buffer.from(tx.messageBytes)).digest('hex')};
}

// Detached from the public app; callers provide fixed fixture scopes, never arbitrary request targets.
export function createLocalRemediationSession(configuration:Config,enabled:()=>boolean,clock=Date.now) {
  const config={...configuration,scope:structuredClone(configuration.scope)} as Config;
  const policy=config.kind==='spl'?{...config.policy}:null;
  let current:Session|null=null;
  let busy=false;
  const refusal = (outcome:'disabled'|'unavailable'|'busy'|'refresh_required') => ({outcome});
  function allowed() {
    if (!enabled()) {current=null;return false;}
    return true;
  }
  async function generate(wallet:Wallet, reviewed?:Session) {
    if (config.kind==='spl'&&policy) {
      const scope=reviewed?.kind==='spl'?{...config.scope,observedSlot:reviewed.action.slot}:config.scope;
      const prepared=await prepareSplRevoke(scope,wallet,policy,config.reader.read.bind(config.reader),clock);
      return prepared.outcome==='prepared' ? {outcome:'prepared' as const,kind:'spl' as const,action:prepared.action} : prepared;
    }
    if (config.kind==='weth') {
      const scope=reviewed?.kind==='weth'?{...config.scope,observed:reviewed.action.anchor}:config.scope;
      const prepared=await prepareWethRevoke(scope,wallet,config.genesis,config.reader,clock);
      return prepared.outcome==='prepared' ? {outcome:'prepared' as const,kind:'weth' as const,action:prepared.action} : prepared;
    }
    return {outcome:'unavailable' as const};
  }
  return {
    context() {
      return allowed() ? {kind:config.kind,scope:structuredClone(config.scope),genesis:config.kind==='spl'?config.policy.genesis:config.genesis} : null;
    },
    async prepare(wallet:Wallet) {
      if (!allowed()) return refusal('disabled');
      if (busy) return refusal('busy');
      if (current?.stage==='wallet_requested' && current.until>clock()) return refusal('busy');
      busy=true;
      current=null;
      try {
        const result=await generate(wallet);
        if (!allowed()) return refusal('disabled');
        if (result.outcome!=='prepared') return result;
        const id=randomUUID();
        current=result.kind==='spl' ? {id,kind:result.kind,action:result.action,stage:'review',until:result.action.expiresAt,submission:null}
          : {id,kind:result.kind,action:result.action,stage:'review',until:result.action.expiresAt,submission:null};
        const finalized=result.kind==='spl' ? {slot:result.action.slot} : {...result.action.anchor};
        return {outcome:'review' as const,id,expiresAt:current.until,kind:current.kind,scope:structuredClone(config.scope),finalized};
      } finally {busy=false;}
    },
    async handoff(id:string,wallet:Wallet) {
      if (!allowed()) return refusal('disabled');
      if (busy) return refusal('busy');
      const previous=current;
      if (!previous || previous.id!==id || previous.stage!=='review' || clock()>=previous.until) return refusal('refresh_required');
      busy=true;
      try {
        const result=await generate(wallet,previous);
        if (!allowed()) return refusal('disabled');
        if (result.outcome!=='prepared' || result.kind!==previous.kind || clock()>=previous.until) return refusal('refresh_required');
        if (result.kind==='spl'&&config.kind==='spl'&&policy) {
          const lifetime=await config.reader.latestBlockhash(result.action.slot);
          if (!allowed()) return refusal('disabled');
          if (clock()>=previous.until || !splRevokeIsHandoffReady(result.action,wallet,policy,clock())) return refusal('refresh_required');
          const {unsigned,messageSha256}=unsignedSpl(result.action,lifetime);
          current={id,kind:'spl',action:result.action,stage:'wallet_requested',until:clock()+600_000,submission:null,messageSha256};
          return {outcome:'wallet_request' as const,kind:'spl' as const,expiresAt:previous.until,
            finalized:{slot:result.action.slot},blockhash:lifetime.blockhash,unsigned};
        }
        if (result.kind==='weth'&&config.kind==='weth'&&wethRevokeIsHandoffReady(result.action,wallet,config.genesis,clock())) {
          current={id,kind:'weth',action:result.action,stage:'wallet_requested',until:clock()+600_000,submission:null};
          return {outcome:'wallet_request' as const,kind:'weth' as const,expiresAt:previous.until,
            finalized:{...result.action.anchor},payload:{...result.action.payload}};
        }
        return refusal('refresh_required');
      } catch {return refusal('unavailable');} finally {busy=false;}
    },
    async verify(id:string,submission:string) {
      if (!allowed()) return refusal('disabled');
      if (busy) return refusal('busy');
      const previous=current;
      if (!previous || previous.id!==id || previous.stage!=='wallet_requested' || clock()>=previous.until ||
          (previous.submission!==null && previous.submission!==submission)) return refusal('refresh_required');
      if (previous.kind==='spl' ? typeof submission!=='string' || submission.length>88 || !isSignature(submission)
          : !evmWord(submission) || /^0x0+$/.test(submission) || submission!==submission.toLowerCase()) return refusal('unavailable');
      previous.submission=submission;
      busy=true;
      try {
        const result=previous.kind==='spl'&&config.kind==='spl'&&policy
          ? await verifySplRevoke(previous.action,submission,policy,config.reader.receipt.bind(config.reader),
            config.reader.read.bind(config.reader),previous.messageSha256)
          : previous.kind==='weth'&&config.kind==='weth'
            ? await verifyWethRevoke(previous.action,submission,config.genesis,config.reader) : refusal('unavailable');
        return allowed() ? result : refusal('disabled');
      } finally {busy=false;}
    },
    reset() {
      if (busy) return false;
      current=null;
      return true;
    },
  };
}
