import { address, isSome } from '@solana/kit';
import { getMintDecoder, getMintSize, getTokenDecoder, getTokenSize, AccountState } from '@solana-program/token';
import { getExtensionDecoder, getExtensionEncoder, TOKEN_2022_PROGRAM_ADDRESS, type Extension } from '@solana-program/token-2022';
import type { MintAccountRead } from './mint-state.js';
import type { ProgramRead } from './wallet-state.js';

const MAX_ACCOUNT_BYTES = 4096;
const MAX_EXTENSIONS = 32;
const MULTISIG_SIZE = 355;
const ZERO_KEY = '11111111111111111111111111111111';
const ACCOUNT_ONLY = new Set<Extension['__kind']>(['TransferFeeAmount', 'ConfidentialTransferAccount', 'ImmutableOwner',
  'MemoTransfer', 'CpiGuard', 'NonTransferableAccount', 'TransferHookAccount', 'ConfidentialTransferFeeAmount', 'PausableAccount']);
const unset = (key: string) => key === ZERO_KEY ? null : key;

function decodeEvidence(raw: unknown, kind: 'mint' | 'account') {
  const account = raw as {owner?: unknown; executable?: unknown; data?: unknown} | null;
  if (account?.owner !== TOKEN_2022_PROGRAM_ADDRESS || account.executable !== false || !Array.isArray(account.data) ||
      account.data.length !== 2 || account.data[1] !== 'base64' || typeof account.data[0] !== 'string' ||
      account.data[0].length > Math.ceil(MAX_ACCOUNT_BYTES / 3) * 4) throw new Error('invalid_token2022_evidence');
  const bytes = Buffer.from(account.data[0], 'base64');
  const mint = kind === 'mint';
  const accountSize = getTokenSize();
  const baseSize = mint ? getMintSize() : accountSize;
  if (bytes.length < baseSize || bytes.length > MAX_ACCOUNT_BYTES || bytes.length === MULTISIG_SIZE ||
      bytes.toString('base64') !== account.data[0]) throw new Error('invalid_token2022_layout');
  for (const offset of mint ? [0, 46] : [72, 109, 129]) {
    if (bytes.readUInt32LE(offset) > 1) throw new Error('invalid_token2022_option');
  }
  if (mint && bytes[45] !== 1) throw new Error('uninitialized_token2022_mint');

  const extensions = new Map<Extension['__kind'], Extension>();
  if (bytes.length !== baseSize) {
    if (bytes[accountSize] !== (mint ? 1 : 2) ||
        bytes.subarray(baseSize, accountSize).some(byte => byte !== 0)) throw new Error('invalid_token2022_account_type');
    const decoder = getExtensionDecoder();
    const encoder = getExtensionEncoder();
    for (let offset = accountSize + 1; offset < bytes.length;) {
      if (bytes.length - offset < 4 || bytes.readUInt16LE(offset) === 0) {
        if (bytes.subarray(offset).some(byte => byte !== 0)) throw new Error('invalid_token2022_padding');
        break;
      }
      const end = offset + 4 + bytes.readUInt16LE(offset + 2);
      if (end > bytes.length || extensions.size >= MAX_EXTENSIONS) throw new Error('invalid_token2022_extension_length');
      const entry = bytes.subarray(offset, end);
      const extension = decoder.decode(entry);
      const canonical = encoder.encode(extension);
      if (entry.length !== canonical.length || entry.some((byte, index) => byte !== canonical[index]) || extensions.has(extension.__kind) ||
          ACCOUNT_ONLY.has(extension.__kind) === mint) throw new Error('invalid_token2022_extension');
      extensions.set(extension.__kind, extension);
      offset = end;
    }
  }
  return {base: bytes.subarray(0, baseSize), extensions};
}

export function decodeToken2022Account(raw: unknown, wallet: string) {
  const {base, extensions} = decodeEvidence(raw, 'account');
  const decoded = getTokenDecoder().decode(base);
  if (decoded.owner !== wallet || (decoded.state !== AccountState.Initialized && decoded.state !== AccountState.Frozen)) {
    throw new Error('invalid_token2022_account_context');
  }
  return {
    mint: decoded.mint, closeAuthority: isSome(decoded.closeAuthority) ? decoded.closeAuthority.value : null,
    state: decoded.state === AccountState.Frozen ? 'frozen' as const : 'initialized' as const,
    extensions: [...extensions.keys()].sort(),
  };
}

export function decodeToken2022Mint(raw: unknown) {
  const {base, extensions} = decodeEvidence(raw, 'mint');
  const decoded = getMintDecoder().decode(base);
  const delegate = extensions.get('PermanentDelegate');
  const close = extensions.get('MintCloseAuthority');
  const hook = extensions.get('TransferHook');
  return {
    mintAuthority: isSome(decoded.mintAuthority) ? decoded.mintAuthority.value : null,
    freezeAuthority: isSome(decoded.freezeAuthority) ? decoded.freezeAuthority.value : null,
    mintCloseAuthority: close?.__kind === 'MintCloseAuthority' ? unset(close.closeAuthority) : null,
    permanentDelegate: delegate?.__kind === 'PermanentDelegate' ? unset(delegate.delegate) : null,
    transferHookAuthority: hook?.__kind === 'TransferHook' ? unset(hook.authority) : null,
    transferHookProgram: hook?.__kind === 'TransferHook' ? unset(hook.programId) : null,
    extensions: [...extensions.keys()].sort(),
  };
}

type AuthorityEvidence = {
  version: 'token2022-authority-v1';
  status: 'complete' | 'partial' | 'unavailable';
  accountSlot: number | null;
  mintSlot: number | null;
  accounts: ({account: string} & ReturnType<typeof decodeToken2022Account>)[];
  mints: ({mint: string} & ReturnType<typeof decodeToken2022Mint>)[];
};

export async function readToken2022Authorities(wallet: string, read: ProgramRead,
  readMints: (mints: string[], minimumSlot: number) => Promise<MintAccountRead>): Promise<AuthorityEvidence> {
  const result: AuthorityEvidence = {version: 'token2022-authority-v1', status: 'unavailable',
    accountSlot: null, mintSlot: null, accounts: [], mints: []};
  if ('reason' in read || !Number.isSafeInteger(read.slot) || read.slot < 0 || !Array.isArray(read.accounts)) return result;
  result.accountSlot = read.slot;
  result.status = 'partial';
  if (read.accounts.length > 100) return result;
  const seen = new Set<string>();
  for (const raw of read.accounts) {
    try {
      const row = raw as {pubkey?: unknown; account?: unknown} | null;
      if (typeof row?.pubkey !== 'string' || row.pubkey.length < 32 || row.pubkey.length > 44 ||
          address(row.pubkey) !== row.pubkey || seen.has(row.pubkey)) return {...result, accounts: []};
      seen.add(row.pubkey);
      result.accounts.push({account: row.pubkey, ...decodeToken2022Account(row.account, wallet)});
    } catch { return {...result, accounts: []}; }
  }
  result.accounts.sort((a, b) => a.account.localeCompare(b.account));
  const mints = [...new Set(result.accounts.map(row => row.mint))].sort();
  if (!mints.length) {
    result.status = 'complete';
    return result;
  }
  if (mints.length > 32) return result;
  try {
    const batch = await readMints(mints, read.slot);
    if (!Number.isSafeInteger(batch.slot) || batch.slot < read.slot || batch.accounts.length !== mints.length) return result;
    result.mintSlot = batch.slot;
    for (const [index, mint] of mints.entries()) {
      try { result.mints.push({mint, ...decodeToken2022Mint(batch.accounts[index])}); }
      catch { /* Unrecognized or missing mint data stays unobserved. */ }
    }
    if (result.mints.length === mints.length) result.status = 'complete';
  } catch { /* Provider failure is partial once the account inventory is known. */ }
  return result;
}
