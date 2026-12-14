import { keccak256 } from 'viem';
import { evmWord, type PermissionCandidate } from './permission-candidates.js';

export const UNISWAP_V3_NFT = '0xc36442b4a4522e871399cd717abdd847ab11fe88';
export const ENS_NAME_WRAPPER = '0xd4416b13d2b3a9abae7acd5d6c2bbdbe25686401';
export const NFT_INTERFACES = ['0x01ffc9a7','0xffffffff','0x80ac58cd','0xd9b67a26'] as const;
export type NftInterfaceId = typeof NFT_INTERFACES[number];
type Standard = 'erc721'|'erc1155';
const reviewed = new Map<string,{standard:Standard;hash:string;interfaceId:NftInterfaceId}>([
  [UNISWAP_V3_NFT,{standard:'erc721',hash:'0x692e658b31cbe3407682854806658d315d61a58c7e4933a2f91d383dc00736c6',interfaceId:'0x80ac58cd'}],
  [ENS_NAME_WRAPPER,{standard:'erc1155',hash:'0xb2d3098f0579718d88a04ee65d3c6827a76823316ceed387945ad993fc6dbb6c',interfaceId:'0xd9b67a26'}],
]);
function wordBoolean(raw: unknown) {
  if (!evmWord(raw) || BigInt(raw)>1n) throw new Error('invalid_nft_bool');
  return BigInt(raw)===1n;
}
function wordAddress(raw: unknown) {
  if (!evmWord(raw) || !/^0x0{24}/i.test(raw)) throw new Error('invalid_nft_address');
  return '0x'+raw.slice(26).toLowerCase();
}
const zero = '0x'+'0'.repeat(40);

export function createReviewedNftVerifier(readCode:(token:string)=>Promise<`0x${string}`>,
  readInterface:(token:string,id:NftInterfaceId)=>Promise<unknown>) {
  return async (token:string):Promise<Standard|null> => {
    const expected = reviewed.get(token);
    if (!expected || keccak256(await readCode(token))!==expected.hash) return null;
    if (!wordBoolean(await readInterface(token,'0x01ffc9a7')) || wordBoolean(await readInterface(token,'0xffffffff')) ||
        !wordBoolean(await readInterface(token,expected.interfaceId))) return null;
    return expected.standard;
  };
}
type Reader = {verifiedInterface(token:string):Promise<Standard|null>;
  readNftOwner(token:string,id:string):Promise<unknown>;readNftApproved(token:string,id:string):Promise<unknown>;
  readNftOperator(token:string,operator:string):Promise<unknown>};
type Item = PermissionCandidate & (
  {state:'positive'|'zero';standard:Standard;spender?:string;reason?:'owner_changed'}
  | {state:'unavailable'|'unsupported';reason:string}
);

export async function readNftPermissions(wallet:string,candidates:PermissionCandidate[],reader:Reader) {
  const items: Item[] = [];
  const verified = new Map<string,Standard|null>();
  const failed = new Set<string>();
  let attempts = 0;
  for (const candidate of candidates) {
    if (candidate.kind==='erc20') continue;
    if (attempts>=4) {
      items.push({...candidate,state:'unavailable',reason:'state_read_budget'});
      continue;
    }
    attempts++;
    try {
      if (failed.has(candidate.token)) throw new Error('nft_interface_unavailable');
      if (!verified.has(candidate.token)) {
        try {verified.set(candidate.token,await reader.verifiedInterface(candidate.token));}
        catch(error) {failed.add(candidate.token);throw error;}
      }
      const standard = verified.get(candidate.token);
      if (!standard || (candidate.kind==='erc721_token' && standard!=='erc721')) {
        items.push({...candidate,state:'unsupported',reason:'nft_interface_not_reviewed'});
      } else if (candidate.kind==='erc721_token') {
        const owner = wordAddress(await reader.readNftOwner(candidate.token,candidate.tokenId));
        if (owner===zero) throw new Error('nft_owner_unavailable');
        if (owner!==wallet) items.push({...candidate,standard,state:'zero',reason:'owner_changed'});
        else {
          const spender = wordAddress(await reader.readNftApproved(candidate.token,candidate.tokenId));
          items.push({...candidate,standard,state:spender===zero ? 'zero' : 'positive',...(spender!==zero ? {spender} : {})});
        }
      } else {
        const approved = wordBoolean(await reader.readNftOperator(candidate.token,candidate.spender));
        items.push({...candidate,standard,state:approved ? 'positive' : 'zero'});
      }
    } catch {items.push({...candidate,state:'unavailable',reason:'state_read_unavailable'});}
  }
  return {items};
}
