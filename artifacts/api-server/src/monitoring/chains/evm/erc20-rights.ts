import { keccak256 } from 'viem';
import { evmWord, type PermissionCandidate } from './permission-candidates.js';

export const WETH_MAINNET = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
export const WETH_RUNTIME = '0xd0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23';
const max = (1n << 256n)-1n;
const maxPairs = 5;

export function createReviewedErc20Verifier(readCode: (token: string) => Promise<`0x${string}`>) {
  return async (token: string) => token === WETH_MAINNET && keccak256(await readCode(token)) === WETH_RUNTIME;
}

type Reader = {verifiedInterface(token: string): Promise<boolean>;readAllowance(token: string,spender: string): Promise<unknown>;
  readBalance(token: string): Promise<unknown>};
type Item = PermissionCandidate & (
  {state:'positive'|'zero';allowanceRaw:string;balanceRaw:string;allowanceBalanceCapRaw:string;fullRange:boolean}
  | {state:'unsupported'|'unavailable';reason:string}
);
export async function readErc20Permissions(candidates: PermissionCandidate[], reader: Reader) {
  const checked = new Map<string,boolean>();
  const balances = new Map<string,bigint>();
  const items: Item[] = [];
  let budget = 0;
  for (const candidate of candidates) {
    if (candidate.kind !== 'erc20') {
      items.push({...candidate,state:'unsupported',reason:'different_permission_kind'});
      continue;
    }
    if (budget >= maxPairs) {
      items.push({...candidate,state:'unavailable',reason:'state_read_budget'});
      continue;
    }
    // Unknown interface rows also consume a pair budget; provider errors cannot increase the limit.
    budget++;
    try {
      if (!checked.has(candidate.token)) checked.set(candidate.token,await reader.verifiedInterface(candidate.token));
      if (!checked.get(candidate.token)) {
        items.push({...candidate,state:'unsupported',reason:'token_interface_not_reviewed'});
        continue;
      }
      const allowanceWord = await reader.readAllowance(candidate.token,candidate.spender);
      if (!evmWord(allowanceWord)) throw new Error('invalid_allowance');
      const allowance = BigInt(allowanceWord);
      if (!balances.has(candidate.token)) {
        const balanceWord = await reader.readBalance(candidate.token);
        if (!evmWord(balanceWord)) throw new Error('invalid_balance');
        balances.set(candidate.token,BigInt(balanceWord));
      }
      const balance = balances.get(candidate.token)!;
      items.push({...candidate,state:allowance === 0n ? 'zero' : 'positive',allowanceRaw:allowance.toString(),
        balanceRaw:balance.toString(),allowanceBalanceCapRaw:(allowance<balance ? allowance : balance).toString(),fullRange:allowance===max});
    } catch {items.push({...candidate,state:'unavailable',reason:'state_read_unavailable'});}
  }
  return {items};
}
