import {address, appendTransactionMessageInstructions, createNoopSigner, createTransactionMessage,
  generateKeyPairSigner, getTransactionEncoder, partiallySignTransactionMessageWithSigners,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash} from '@solana/kit';
import {findAssociatedTokenPda, getApproveCheckedInstruction, getCreateAssociatedTokenIdempotentInstruction,
  getCreateMintInstructionPlan, getMintToCheckedInstruction, getRevokeInstruction, TOKEN_PROGRAM_ADDRESS} from '@solana-program/token';

import {control} from './control.mjs';
export {control} from './control.mjs';

async function encode(owner, lifetime, instructions) {
  let message = createTransactionMessage({version: 0});
  message = setTransactionMessageFeePayerSigner(owner, message);
  message = setTransactionMessageLifetimeUsingBlockhash(lifetime, message);
  const tx = await partiallySignTransactionMessageWithSigners(appendTransactionMessageInstructions(instructions, message));
  return {bytes: getTransactionEncoder().encode(tx), signatures: tx.signatures, instructions};
}

export async function buildRevoke(wallet, lifetime) {
  if (wallet !== control.wallet) throw new Error('Bitte die urspruengliche Test-Wallet in Phantom waehlen.');
  const owner = createNoopSigner(address(wallet));
  const instructions = [getRevokeInstruction({source: address(control.ata), owner})];
  return {...await encode(owner, lifetime, instructions), delegate: control.delegate};
}

export async function buildFixture(wallet, lifetime, rent) {
  const owner = createNoopSigner(address(wallet));
  const mint = await generateKeyPairSigner();
  const {address: delegate} = await generateKeyPairSigner();
  const [ata] = await findAssociatedTokenPda({owner: owner.address, tokenProgram: TOKEN_PROGRAM_ADDRESS, mint: mint.address});
  const plan = getCreateMintInstructionPlan({payer: owner, newMint: mint, decimals: 0,
    mintAuthority: owner.address, mintAccountLamports: Number(rent)});
  if (plan.kind !== 'sequential' || plan.plans.length !== 2 || plan.plans.some(item => item.kind !== 'single')) {
    throw new Error('Unexpected mint plan');
  }
  const instructions = [...plan.plans.map(item => item.instruction),
    getCreateAssociatedTokenIdempotentInstruction({payer: owner, owner: owner.address, mint: mint.address, ata}),
    getMintToCheckedInstruction({mint: mint.address, token: ata, mintAuthority: owner, amount: 10n, decimals: 0}),
    getApproveCheckedInstruction({mint: mint.address, source: ata, delegate, owner, amount: 1n, decimals: 0})];
  return {...await encode(owner, lifetime, instructions), mint: mint.address, delegate, ata};
}
