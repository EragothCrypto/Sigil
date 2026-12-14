export const PERMISSION_QUESTIONS = [
  ['why','Why am I seeing this?'], ['change','What changed?'],
  ['capability','What can this permission do?'], ['next','What can I do?'],
] as const;
type Question = typeof PERMISSION_QUESTIONS[number][0];
export type EvidenceRef = 'record'|'comparison'|'source'|'guidance';
type Answer = {status:'answered'|'unavailable'|'refused';text:string;refs:readonly EvidenceRef[]};
export type PermissionContext = Readonly<Record<Question,Answer>>;
const weth='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const sushi='0x044b75f554b886a065b9567891e45c79542d7357';
const permit2='0x000000000022d473030f116ddee9f6b43ac78ba3';
const uniNft='0xc36442b4a4522e871399cd717abdd847ab11fe88';
const ensWrapper='0xd4416b13d2b3a9abae7acd5d6c2bbdbe25686401';
const legacyProgram='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const addr=/^0x[a-f0-9]{40}$/;
const splAddr=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const uint=(value:unknown,bits:number):value is string => typeof value==='string' && /^(0|[1-9][0-9]{0,77})$/.test(value) &&
  BigInt(value)<(1n<<BigInt(bits));
const slot=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const answer=(text:string,refs:EvidenceRef[]=['record']):Answer=>({status:'answered',text,refs});
const missing=(text:string,refs:EvidenceRef[]=['record']):Answer=>({status:'unavailable',text,refs});

function limited(reason:string,example=false):PermissionContext {
  const refs:EvidenceRef[]=example?[]:['record'];
  return {why:missing(reason,refs),change:missing('No comparable change was established for this permission.',refs),
    capability:missing('This evidence does not establish a current permission capability.',refs),
    next:missing(example?'Run a read-only check on a public wallet to inspect actual evidence.'
      :'Review manually. Refresh the read-only evidence before acting.',refs)};
}

export function evmPermissionContext(input:{
  chain:string;fresh:boolean;block:string;kind:string;token:string;spender?:string;tokenId?:string;
  state:string;allowanceRaw?:string;standard?:string;incident?:boolean;
  watchId?:string;blockHash?:string;
  previous?:{watchId:string;chain:string;token:string;spender?:string;block:string;blockHash:string;allowanceRaw:string};
}):PermissionContext {
  if (!input.fresh) return limited('This is a past observation. Current rights were not established.');
  if (input.chain!=='eip155:1'||!uint(input.block,64)||input.state!=='positive'||
      !input.spender||!addr.test(input.spender)||/^0x0+$/.test(input.spender)) return limited('No supported positive permission was established.');
  if (input.spender===permit2) return limited('A direct allowance to Permit2 does not establish any of its separate permissions.');
  const where=`At finalized Ethereum block ${input.block}`;
  const noComparison=missing('Only one finalized permission observation is available here. It cannot establish a change.');
  if(input.kind==='erc20'&&input.token===weth&&uint(input.allowanceRaw,256)&&input.allowanceRaw!=='0'){
    const matched=input.incident===true&&input.spender===sushi;
    const prior=input.previous;
    const comparable=prior&&!!input.watchId&&prior.watchId===input.watchId&&prior.chain===input.chain&&
      prior.token===input.token&&prior.spender===input.spender&&uint(prior.block,64)&&BigInt(prior.block)<BigInt(input.block)&&
      /^0x[a-f0-9]{64}$/.test(prior.blockHash)&&typeof input.blockHash==='string'&&/^0x[a-f0-9]{64}$/.test(input.blockHash)&&
      input.blockHash!==prior.blockHash&&uint(prior.allowanceRaw,256);
    const change=comparable?answer(`Recorded allowance: ${prior.allowanceRaw} raw units at finalized block ${prior.block}; ${input.allowanceRaw} at block ${input.block}. This compares two observations and does not establish a cause.`,
      ['record','comparison']):noComparison;
    return {change,
      why:answer(matched?`${where}, the reviewed WETH contract reported a positive allowance to the old Sushi router named in the historical incident. This does not establish current exploitability or loss.`
        :`${where}, the reviewed WETH contract reported a positive allowance to this spender.`,matched?['record','source']:['record']),
      capability:answer(`The reviewed WETH contract reported an allowance of ${input.allowanceRaw} raw units. It is not a guaranteed spendable amount or authority over other assets.`),
      next:answer('Compare the exact token and spender with your intended use. The review guidance is read-only and cannot revoke it.',['record','guidance'])};
  }
  const tokenSpecific=input.kind==='erc721_token'&&input.token===uniNft&&input.standard==='erc721'&&uint(input.tokenId,256);
  const operator=input.kind==='nft_operator'&&((input.token===uniNft&&input.standard==='erc721')||
    (input.token===ensWrapper&&input.standard==='erc1155'));
  if (!tokenSpecific&&!operator) return limited('This token or permission type is outside the reviewed scope.');
  return {change:noComparison,why:answer(`${where}, a positive approval was reported by the reviewed NFT contract.`),
    capability:answer(tokenSpecific?'This is approval for the recorded token ID only.':
      'This operator approval applies on the recorded NFT contract, not across the whole wallet. The set of transferable tokens was not established.'),
    next:answer('Review the exact token or collection and approved address manually. This view cannot prepare or submit a transaction.')};
}

export function splPermissionContext(input:{
  scope:string;fresh:boolean;synthetic?:boolean;cluster:string;wallet:string;account:string;mint:string;delegate:string;
  slot:number;delegatedRaw:string;spendableRaw:string;state:string;program:string;
  comparison?:{wallet:string;cluster:string;account:string;mint:string;beforeSlot:number;afterSlot:number;kind:string};
}):PermissionContext {
  if (input.synthetic) return limited('Example data is not evidence about a wallet.',true);
  if (!input.fresh) return limited('This is a past observation. Current rights were not established.');
  if(input.scope!=='solana'||!['devnet','mainnet-beta'].includes(input.cluster)||![input.wallet,input.account,input.mint,input.delegate].every(v=>splAddr.test(v))||
     !slot(input.slot)||input.program!==legacyProgram||!['initialized','frozen'].includes(input.state)||
     !uint(input.delegatedRaw,64)||!uint(input.spendableRaw,64)||BigInt(input.spendableRaw)>BigInt(input.delegatedRaw)||
     (input.state==='frozen'&&input.spendableRaw!=='0')) return limited('No supported legacy SPL permission was established.');
  const delta=input.comparison;
  const changes = {
    added:'Delegate newly observed',replaced:'Delegate address changed',allowance_changed:'Delegated allowance changed',
    account_state_changed:'Recorded account state changed',unchanged:'No change to the checked delegate, allowance or account state was observed',
  } as const;
  const validDelta=delta&&delta.wallet===input.wallet&&delta.cluster===input.cluster&&delta.account===input.account&&delta.mint===input.mint&&
    slot(delta.beforeSlot)&&delta.afterSlot===input.slot&&delta.beforeSlot<delta.afterSlot&&Object.hasOwn(changes,delta.kind);
  return {
    why:answer(`At finalized Solana slot ${input.slot}, a delegate was decoded for this legacy SPL token account. This does not establish an incident or malicious intent.`),
    change:validDelta ? answer(`${changes[delta.kind as keyof typeof changes]} between finalized slots ${delta.beforeSlot} and ${delta.afterSlot}. This does not establish the cause.`,['record','comparison'])
      : missing('No comparable change was established for this exact token account.'),
    capability:answer(input.state==='frozen'?'The account was frozen and the observed ordinary bound was zero. That does not rule out future changes.'
      :`The observed ordinary transfer or non-native burn upper bound is ${input.spendableRaw} raw units for this token account. It is not guaranteed executable.`),
    next:answer('Compare the token account, mint and delegate with what you intended. Review any change in your own wallet; nothing is signed or revoked here.',['record','guidance']),
  };
}

export function answerPermissionQuestion(context:PermissionContext,question:unknown):Answer {
  if (typeof question==='string'&&PERMISSION_QUESTIONS.some(([id])=>id===question)) return context[question as Question];
  return {status:'refused',text:'Choose one of the four evidence questions.',refs:[]};
}
