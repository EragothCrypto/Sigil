import { createHash } from 'node:crypto';
import { AccountRole, decompileTransactionMessage, getAddressEncoder, getBase58Decoder,
  getCompiledTransactionMessageDecoder, getTransactionDecoder, getTransactionEncoder, isBlockhash, isSignature } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { validSolanaAddress } from '../monitoring/chains/solana/wallet-state.js';
import { boundedRpcJson } from '../routes/sigil/evidence-rpc.js';
import { validLocalSplPolicy, validateSplRevokeInstruction, type LocalSplPolicy, type ReadSplState } from './spl-revoke.js';

type Method = 'getGenesisHash'|'getMultipleAccounts'|'getSignatureStatuses'|'getTransaction'|'getLatestBlockhash';
const record = (v:unknown):v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v);
const slot = (v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
const unavailable = () => Error('local_spl_read_unavailable');
const maxWireBytes = 1232;

async function decodeReceipt(value:unknown,expected:string) {
  if (!Array.isArray(value) || value.length!==2 || value[1]!=='base64' || typeof value[0]!=='string' ||
      value[0].length>Math.ceil(maxWireBytes/3)*4) throw unavailable();
  const bytes=Buffer.from(value[0],'base64');
  if (bytes.length>maxWireBytes || bytes.toString('base64')!==value[0]) throw unavailable();
  const tx=getTransactionDecoder().decode(bytes);
  if (!bytes.equals(Buffer.from(getTransactionEncoder().encode(tx)))) throw unavailable();
  const compiled=getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (compiled.version!=='legacy' || compiled.staticAccounts.length!==3) throw unavailable();
  const decoded=decompileTransactionMessage(compiled);
  const owner=decoded.feePayer.address;
  const signature=tx.signatures[owner];
  if (Object.keys(tx.signatures).length!==1 || !signature || getBase58Decoder().decode(signature)!==expected ||
      decoded.instructions.length!==1) throw unavailable();
  const [ix]=decoded.instructions;
  if (!ix?.accounts || ix.accounts.length!==2 || !ix.data ||
      ix.accounts[0]?.role!==AccountRole.WRITABLE || ix.accounts[1]?.address!==owner ||
      ix.accounts[1]?.role!==AccountRole.WRITABLE_SIGNER) throw unavailable();
  const normalized=[{programAddress:ix.programAddress,data:Array.from(ix.data),
    accounts:[{address:ix.accounts[0].address,role:AccountRole.WRITABLE},{address:owner,role:AccountRole.READONLY_SIGNER}]}];
  if (!validateSplRevokeInstruction(normalized,{owner,account:ix.accounts[0].address})) throw unavailable();
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(getAddressEncoder().encode(owner)),{name:'Ed25519'},false,['verify']);
  if (!await crypto.subtle.verify('Ed25519',key,Uint8Array.from(signature),Uint8Array.from(tx.messageBytes))) throw unavailable();
  return {signer:owner,instructions:normalized,messageSha256:createHash('sha256').update(Buffer.from(tx.messageBytes)).digest('hex')};
}

export function createLocalSplReader(origin:string,configured:LocalSplPolicy,transport:typeof fetch = fetch) {
  const parsed=new URL(origin);
  const policy={...configured};
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin) || parsed.origin!==origin ||
      !parsed.port || !validLocalSplPolicy(policy)) throw Error('local_spl_origin_or_policy_invalid');
  function session() {
    let id=0;
    const deadline=AbortSignal.timeout(10_000);
    async function rpc(method:Method,params:unknown[]) {
      if (id>=5 || deadline.aborted) throw unavailable();
      const requestId=++id;
      const response=await transport(origin,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        signal:deadline,body:JSON.stringify({jsonrpc:'2.0',id:requestId,method,params})});
      const result=await boundedRpcJson(response);
      if (!record(result) || result.jsonrpc!=='2.0' || result.id!==requestId || Object.hasOwn(result,'error') ||
        !Object.hasOwn(result,'result')) throw unavailable();
      return result.result;
    }
    return {rpc,async verify() {if (await rpc('getGenesisHash',[])!==policy.genesis) throw unavailable();}};
  }
  const read:ReadSplState=async (accounts,minimumSlot)=>{
    if (!slot(minimumSlot) || !Array.isArray(accounts) || accounts.length!==(policy.programData?4:3) ||
        new Set(accounts).size!==accounts.length || !accounts.every(validSolanaAddress) ||
        accounts[2]!==TOKEN_PROGRAM_ADDRESS || accounts[3]!==policy.programData) throw unavailable();
    const io=session();
    await io.verify();
    const result=await io.rpc('getMultipleAccounts',[accounts,{encoding:'base64',commitment:'finalized',minContextSlot:minimumSlot}]);
    if (!record(result) || !record(result.context) || !slot(result.context.slot) || result.context.slot<minimumSlot ||
        !Array.isArray(result.value) || result.value.length!==accounts.length) throw unavailable();
    return {genesis:policy.genesis,slot:result.context.slot,accounts:result.value};
  };
  return {
    read,
    async latestBlockhash(minimumSlot:number) {
      if (!slot(minimumSlot)) throw unavailable();
      const io=session();
      await io.verify();
      const result=await io.rpc('getLatestBlockhash',[{commitment:'finalized',minContextSlot:minimumSlot}]);
      if (!record(result) || !record(result.context) || !slot(result.context.slot) || result.context.slot<minimumSlot ||
          !record(result.value) || typeof result.value.blockhash!=='string' || !isBlockhash(result.value.blockhash) ||
          !slot(result.value.lastValidBlockHeight)) throw unavailable();
      return {blockhash:result.value.blockhash,lastValidBlockHeight:result.value.lastValidBlockHeight};
    },
    async receipt(signature:string) {
      if (typeof signature!=='string' || signature.length>88 || !isSignature(signature)) throw unavailable();
      const io=session();
      await io.verify();
      const result=await io.rpc('getSignatureStatuses',[[signature],{searchTransactionHistory:true}]);
      if (!record(result) || !Array.isArray(result.value) || result.value.length!==1) throw unavailable();
      const status:unknown=result.value[0];
      if (status===null) return {genesis:policy.genesis,signature,status:'pending'};
      if (!record(status) || !slot(status.slot) || !['processed','confirmed','finalized'].includes(String(status.confirmationStatus)) ||
          !Object.hasOwn(status,'err')) throw unavailable();
      if (status.confirmationStatus!=='finalized') return {genesis:policy.genesis,signature,status:'pending'};
      const receipt=await io.rpc('getTransaction',[signature,{encoding:'base64',commitment:'finalized',maxSupportedTransactionVersion:0}]);
      if (!record(receipt) || receipt.slot!==status.slot || !record(receipt.meta) || !Object.hasOwn(receipt.meta,'err') ||
          ((receipt.meta.err===null)!==(status.err===null)) ||
          (receipt.meta.innerInstructions!=null && (!Array.isArray(receipt.meta.innerInstructions) ||
            receipt.meta.innerInstructions.length!==0))) throw unavailable();
      const observed=await decodeReceipt(receipt.transaction,signature);
      return {genesis:policy.genesis,signature,status:status.err===null?'finalized':'reverted',slot:status.slot,...observed};
    },
  };
}
