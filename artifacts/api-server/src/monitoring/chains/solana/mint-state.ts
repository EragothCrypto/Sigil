import { isSome } from '@solana/kit';
import { getMintDecoder, getMintSize, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';

export const MAX_MINT_ACCOUNTS = 32;
export type MintAuthorityRead = {
  version: 'legacy-mint-v1';
  status: 'complete' | 'partial' | 'unavailable';
  slot: number | null;
  mints: {mint: string; mintAuthority: string | null; freezeAuthority: string | null}[];
};
export type MintAccountRead = {slot: number; accounts: unknown[]};

export function unavailableMintAuthorities(): MintAuthorityRead {
  return {version: 'legacy-mint-v1', status: 'unavailable', slot: null, mints: []};
}

export function evaluateMintAuthorities(mints: string[], read: MintAccountRead, minimumSlot: number): MintAuthorityRead {
  if (mints.length > MAX_MINT_ACCOUNTS || !Number.isSafeInteger(read.slot) || read.slot < minimumSlot ||
      read.accounts.length !== mints.length) return unavailableMintAuthorities();
  const result: MintAuthorityRead = {version: 'legacy-mint-v1', status: 'complete', slot: read.slot, mints: []};
  for (const [index, mint] of mints.entries()) {
    try {
      const account = read.accounts[index] as {owner?: unknown; executable?: unknown; data?: unknown} | null;
      if (account?.owner !== TOKEN_PROGRAM_ADDRESS || account.executable !== false ||
          !Array.isArray(account.data) || account.data.length !== 2 || account.data[1] !== 'base64' ||
          typeof account.data[0] !== 'string') throw new Error();
      const bytes = Buffer.from(account.data[0], 'base64');
      // Validate both COption tags and the initialized flag before using the official decoder.
      if (bytes.length !== getMintSize() || bytes.toString('base64') !== account.data[0] ||
          bytes.readUInt32LE(0) > 1 || bytes.readUInt32LE(46) > 1 || bytes[45] !== 1) throw new Error();
      const decoded = getMintDecoder().decode(bytes);
      result.mints.push({mint, mintAuthority: isSome(decoded.mintAuthority) ? decoded.mintAuthority.value : null,
        freezeAuthority: isSome(decoded.freezeAuthority) ? decoded.freezeAuthority.value : null});
    } catch {
      result.status = 'partial';
    }
  }
  return result;
}
