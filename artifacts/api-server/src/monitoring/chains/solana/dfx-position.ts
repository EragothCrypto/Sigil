import { getBase58Decoder, getBase58Encoder, isSome } from '@solana/kit';
import { AccountState, getMintDecoder, getMintSize, getTokenDecoder, getTokenSize, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { validSolanaAddress } from './wallet-state.js';
import type { MintAccountRead } from './mint-state.js';

export const DFX_SCOPE = Object.freeze({
  protocol: 'drift-dfx',
  version: 'dfx-held-v1',
  incident: 'drift-2026-04-01-recovery',
  cluster: 'mainnet-beta',
  mint: 'dfxQsZjikuu5DGXPgX7yEpRog74HT5cJgytT3i5iLtw',
  program: 'rdemKHu2ueeKkhwmM2GfJFaqD3zsrj7s3oGMN3dQMJT',
  programData: '2o512osFTgtM2rQApYqj5BdqZKTQPkd5RFqtXbr8JPhy',
  deploymentSlot: 451496928,
  config: '3TvsXpJBndWoG48zoU5HrqYnc5FmDzoAU3w7wnPEXGWN',
  vault: 'ExnjbuQffXYtzKt5J6ErEyKeRbTpU8acBxSjqWAviR1W',
  usdtMint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  source: 'https://www.drift.trade/updates/dfx-claim-and-redemptions',
} as const);

const loader = 'BPFLoaderUpgradeab1e11111111111111111111111';
const layoutTag = Buffer.from([155,12,170,224,30,250,204,130,254]);
const MAX_ACCOUNT_ROWS = 20;
const MAX_SLOT_SPREAD = 32;
const encodeBase58 = getBase58Decoder();
const vaultAddress = Buffer.from(getBase58Encoder().encode(DFX_SCOPE.vault));

type Evidence = {anchorSlot: number; deploymentReadSlot: number; accountSlot: number; deploymentSlot: number};
type Balance = {balanceRaw: string; frozenRaw: string; accountCount: number; decimals: 6};
type Failure = 'unverified_reads' | 'uncomparable_slots' | 'unverified_protocol_anchors' | 'unreviewed_program_version'
  | 'pool_not_active' | 'invalid_holdings';
export type DfxPosition =
  | {state: 'unsupported'}
  | {state: 'incomplete'; reason: Failure}
  | {state: 'current_position' | 'restricted_position' | 'no_match'; evidence: Evidence; position: Balance};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function read(value: unknown, count?: number): value is MintAccountRead {
  return record(value) && typeof value.slot === 'number' && Number.isSafeInteger(value.slot) && value.slot >= 0 &&
    Array.isArray(value.accounts) && (count === undefined || value.accounts.length === count);
}
function bytes(value: unknown, owner: string, length: number, executable = false) {
  if (!record(value) || value.owner !== owner || value.executable !== executable || !Array.isArray(value.data) ||
      value.data.length !== 2 || value.data[1] !== 'base64' || typeof value.data[0] !== 'string' ||
      value.data[0].length !== Math.ceil(length/3)*4) throw new Error('invalid_dfx_account');
  const data = Buffer.from(value.data[0], 'base64');
  if (data.length !== length || data.toString('base64') !== value.data[0]) throw new Error('invalid_dfx_data');
  return data;
}
const keyAt = (b: Buffer, offset: number) => encodeBase58.decode(b.subarray(offset, offset + 32));
function tokenAccount(value: unknown) {
  const b = bytes(value, TOKEN_PROGRAM_ADDRESS, getTokenSize());
  for (const offset of [72,109,129]) if (b.readUInt32LE(offset) > 1) throw new Error('invalid_spl_option');
  const t = getTokenDecoder().decode(b);
  if (isSome(t.isNative) || ![AccountState.Initialized, AccountState.Frozen].includes(t.state)) throw new Error('invalid_spl_state');
  return t;
}

export function evaluateDfxPosition(wallet: string, cluster: string, reads: {anchor?: unknown; deployment?: unknown; holdings?: unknown}): DfxPosition {
  if (cluster !== DFX_SCOPE.cluster) return {state: 'unsupported'};
  const fail = (reason: Failure): DfxPosition => ({state: 'incomplete', reason});
  const {anchor, deployment, holdings} = reads;
  if (!validSolanaAddress(wallet) || !read(anchor, 4) || !read(deployment, 1) || !read(holdings)) return fail('unverified_reads');
  if (anchor.slot < DFX_SCOPE.deploymentSlot || deployment.slot < anchor.slot || holdings.slot < deployment.slot ||
      holdings.slot - anchor.slot > MAX_SLOT_SPREAD) return fail('uncomparable_slots');
  try {
    const mint = bytes(anchor.accounts[0], TOKEN_PROGRAM_ADDRESS, getMintSize());
    if (mint.readUInt32LE(0) !== 0 || mint.readUInt32LE(46) !== 0 || mint[45] !== 1 ||
        getMintDecoder().decode(mint).decimals !== 6) return fail('unverified_protocol_anchors');
    const program = bytes(anchor.accounts[1], loader, 36, true);
    if (program.readUInt32LE(0) !== 2 || keyAt(program, 4) !== DFX_SCOPE.programData) return fail('unverified_protocol_anchors');
    const config = bytes(anchor.accounts[2], DFX_SCOPE.program, 179);
    if (!config.subarray(0,9).equals(layoutTag) || keyAt(config,41) !== DFX_SCOPE.mint || keyAt(config,73) !== DFX_SCOPE.usdtMint ||
        !config.subarray(105,137).equals(vaultAddress) || config[177] > 1 || config[178] > 1) return fail('unverified_protocol_anchors');
    const vault = tokenAccount(anchor.accounts[3]);
    if (vault.mint !== DFX_SCOPE.usdtMint || vault.owner !== DFX_SCOPE.config) return fail('unverified_protocol_anchors');
    const version = bytes(deployment.accounts[0], loader, 13);
    if (version.readUInt32LE(0) !== 3 || version[12] > 1 ||
        version.readBigUInt64LE(4) !== BigInt(DFX_SCOPE.deploymentSlot)) return fail('unreviewed_program_version');
    if (config[177] !== 1 || config[178] !== 0 || vault.state !== AccountState.Initialized || vault.amount === 0n) return fail('pool_not_active');
  } catch {return fail('unverified_protocol_anchors');}

  let balance = 0n; let frozen = 0n; let accountCount = 0;
  const seen = new Set<string>();
  if (holdings.accounts.length > MAX_ACCOUNT_ROWS) return fail('invalid_holdings');
  try {
    for (const row of holdings.accounts) {
      if (!record(row) || !validSolanaAddress(row.pubkey) || seen.has(row.pubkey)) return fail('invalid_holdings');
      seen.add(row.pubkey);
      const t = tokenAccount(row.account);
      if (t.owner !== wallet || t.mint !== DFX_SCOPE.mint) return fail('invalid_holdings');
      if (t.amount === 0n) continue;
      accountCount++;
      if (t.state === AccountState.Frozen) frozen += t.amount;
      else balance += t.amount;
    }
  } catch {return fail('invalid_holdings');}
  return {
    state: balance > 0n ? 'current_position' : frozen > 0n ? 'restricted_position' : 'no_match',
    evidence: {anchorSlot: anchor.slot, deploymentReadSlot: deployment.slot, accountSlot: holdings.slot, deploymentSlot: DFX_SCOPE.deploymentSlot},
    position: {balanceRaw: balance.toString(), frozenRaw: frozen.toString(), accountCount, decimals: 6},
  };
}
