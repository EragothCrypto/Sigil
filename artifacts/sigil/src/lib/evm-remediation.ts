const weth = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const permit2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
export const OLD_SUSHI_ROUTER = '0x044b75f554b886a065b9567891e45c79542d7357';
const externalGuide = 'https://revoke.cash/learn/approvals/how-to-revoke-token-approvals';

export function evmRemediation({fresh,kind,token,spender,state,allowanceRaw}: {
  fresh:boolean; kind:string;token:string;spender?:string;state:string;allowanceRaw?:string;
}): {mode:'manual_review'|'external_review';message:string;href:string|null} {
  const manual = (message:string) => ({mode:'manual_review' as const,message,href:null});
  if (!fresh) return manual('Run a fresh read before deciding whether to change a permission.');
  if (spender === permit2) return manual('Review manually. A direct token allowance to Permit2 does not establish its separate permissions.');
  if (kind!=='erc20' || token!==weth || state!=='positive' || !spender || !/^0x[a-f0-9]{40}$/.test(spender) ||
      /^0x0+$/.test(spender) || !allowanceRaw || !/^[1-9][0-9]{0,77}$/.test(allowanceRaw) || BigInt(allowanceRaw)>=(1n<<256n)) {
    return manual('Review this permission manually. Sigil has no supported revocation guidance for this evidence.');
  }
  return {mode:'external_review',href:externalGuide,
    message:'Verify the Ethereum network and exact WETH spender before removing an allowance you no longer need. Sigil does not prepare or submit a transaction here.'};
}

export function sushiAllowanceReview(fresh:boolean,allowanceRaw:string) {
  return evmRemediation({fresh,kind:'erc20',token:weth,spender:OLD_SUSHI_ROUTER,state:'positive',allowanceRaw});
}
