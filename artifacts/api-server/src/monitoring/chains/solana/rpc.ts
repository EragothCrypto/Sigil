import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { isSignature } from '@solana/kit';
import { validSolanaAddress, TOKEN_2022_PROGRAM, type SolanaCluster, type ProgramRead } from './wallet-state.js';
import { MAX_MINT_ACCOUNTS, type MintAccountRead } from './mint-state.js';
import { DFX_SCOPE, evaluateDfxPosition, type DfxPosition } from './dfx-position.js';

export const SOLANA_CLUSTERS = {
  'mainnet-beta': {endpoint: 'https://api.mainnet.solana.com', genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'},
  devnet: {endpoint: 'https://api.devnet.solana.com', genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'},
} as const;
const METHODS = new Set(['getGenesisHash', 'getTokenAccountsByOwner', 'getMultipleAccounts', 'getAccountInfo',
  'getSignaturesForAddress', 'getTransaction']);
const MAX_BYTES = 512 * 1024;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function dfxContext(result: unknown, minimumSlot: number, count?: number): MintAccountRead {
  if (!record(result) || !record(result.context) || typeof result.context.slot !== 'number' ||
      !Number.isSafeInteger(result.context.slot) || result.context.slot < minimumSlot || !Array.isArray(result.value) ||
      (count !== undefined && result.value.length !== count)) throw new Error('solana_invalid_dfx_context');
  return {slot: result.context.slot, accounts: result.value};
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('solana_rpc_unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0; let body = '';
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('solana_response_limit');
      body += decoder.decode(value, {stream: true});
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } finally { await reader.cancel().catch(() => {}); }
}

export function createSolanaRpc(cluster: SolanaCluster, signal?: AbortSignal, transport: typeof fetch = fetch) {
  if (!Object.hasOwn(SOLANA_CLUSTERS, cluster)) throw new Error('unsupported_solana_cluster');
  const config = SOLANA_CLUSTERS[cluster];
  const deadline = AbortSignal.timeout(18000);
  let attempts = 0; let verified = false;
  const call = async (method: string, params: unknown[]): Promise<unknown> => {
    if (!METHODS.has(method) || !Array.isArray(params) || JSON.stringify(params).length > 2048 || attempts >= 6 || deadline.aborted || signal?.aborted) throw new Error('solana_request_not_supported');
    const id = ++attempts;
    const response = await transport(config.endpoint, {method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id, method, params}),
      signal: AbortSignal.any([deadline, AbortSignal.timeout(6000), ...(signal ? [signal] : [])]),
    });
    const envelope = await boundedJson(response);
    if (!record(envelope) || envelope.jsonrpc !== '2.0' || envelope.id !== id || Object.hasOwn(envelope, 'error') || !Object.hasOwn(envelope, 'result')) throw new Error('solana_invalid_rpc_response');
    return envelope.result;
  };
  return {
    call(method: string, params: unknown[]) {
      if (['getMultipleAccounts', 'getAccountInfo', 'getSignaturesForAddress', 'getTransaction'].includes(method)) {
        throw new Error('solana_request_not_supported');
      }
      return call(method, params);
    },
    async verifyCluster() {
      if (await call('getGenesisHash', []) !== config.genesis) throw new Error('solana_cluster_mismatch');
      verified = true;
    },
    async readAccounts(wallet: string, program: string): Promise<ProgramRead> {
      if (!verified || !validSolanaAddress(wallet) || ![TOKEN_PROGRAM_ADDRESS as string, TOKEN_2022_PROGRAM].includes(program)) throw new Error('solana_invalid_account_query');
      const result = await call('getTokenAccountsByOwner', [wallet, {programId: program}, {encoding: 'base64', commitment: 'finalized'}]);
      if (!record(result) || !record(result.context) || typeof result.context.slot !== 'number' || !Number.isSafeInteger(result.context.slot) || result.context.slot < 0 || !Array.isArray(result.value)) throw new Error('solana_invalid_program_response');
      return {slot: result.context.slot, accounts: result.value};
    },
    async readHistoryPage(wallet: string, limit: number, before?: string) {
      if (!verified || !validSolanaAddress(wallet) || !Number.isInteger(limit) || limit < 1 || limit > 20 ||
          (before !== undefined && (typeof before !== 'string' || before.length > 88 || !isSignature(before)))) {
        throw new Error('solana_invalid_history_query');
      }
      return call('getSignaturesForAddress', [wallet, {
        commitment: 'finalized', limit, ...(before ? {before} : {}),
      }]);
    },
    async readHistoryReceipt(signature: string) {
      if (!verified || typeof signature !== 'string' || signature.length > 88 || !isSignature(signature)) {
        throw new Error('solana_invalid_history_query');
      }
      return call('getTransaction', [signature, {encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0}]);
    },
    async readDfxPosition(wallet: string) {
      if (!verified || cluster !== DFX_SCOPE.cluster || !validSolanaAddress(wallet)) throw new Error('solana_invalid_dfx_query');
      const opts = {encoding: 'base64', commitment: 'finalized'};
      const anchor = dfxContext(await call('getMultipleAccounts',
        [[DFX_SCOPE.mint, DFX_SCOPE.program, DFX_SCOPE.config, DFX_SCOPE.vault], opts]), 0, 4);
      const deployment = dfxContext(await call('getMultipleAccounts',
        [[DFX_SCOPE.programData], {...opts, minContextSlot: anchor.slot, dataSlice: {offset: 0, length: 13}}]), anchor.slot, 1);
      const holdings = dfxContext(await call('getTokenAccountsByOwner',
        [wallet, {mint: DFX_SCOPE.mint}, {...opts, minContextSlot: deployment.slot}]), deployment.slot);
      return {anchor, deployment, holdings};
    },
    async readWalletOwner(wallet: string) {
      if (!verified || !validSolanaAddress(wallet)) throw new Error('solana_invalid_account_query');
      const result = await call('getAccountInfo', [wallet, {
        encoding: 'base64', commitment: 'finalized', dataSlice: {offset: 0, length: 0},
      }]);
      if (!record(result) || !record(result.context) || typeof result.context.slot !== 'number' ||
          !Number.isSafeInteger(result.context.slot) || result.context.slot < 0) throw new Error('solana_invalid_owner_response');
      const slot = result.context.slot;
      const value = result.value;
      if (value === null) return {status: 'missing' as const, account: wallet, owner: null, slot};
      if (!record(value) || !validSolanaAddress(value.owner) || value.executable !== false || !Array.isArray(value.data) ||
          value.data.length !== 2 || value.data[0] !== '' || value.data[1] !== 'base64') throw new Error('solana_invalid_owner_response');
      return {status: 'observed' as const, account: wallet, owner: value.owner, slot};
    },
    async readMints(mints: string[], minimumSlot: number): Promise<MintAccountRead> {
      if (!verified || !mints.length || mints.length > MAX_MINT_ACCOUNTS || new Set(mints).size !== mints.length ||
          mints.some(mint => !validSolanaAddress(mint)) || !Number.isSafeInteger(minimumSlot) || minimumSlot < 0) {
        throw new Error('solana_invalid_mint_query');
      }
      const result = await call('getMultipleAccounts', [mints, {encoding: 'base64', commitment: 'finalized', minContextSlot: minimumSlot}]);
      if (!record(result) || !record(result.context) || typeof result.context.slot !== 'number' ||
          !Number.isSafeInteger(result.context.slot) || result.context.slot < minimumSlot ||
          !Array.isArray(result.value) || result.value.length !== mints.length) throw new Error('solana_invalid_mint_response');
      return {slot: result.context.slot, accounts: result.value};
    },
  };
}

export async function scanDfxPosition(wallet: string, cluster: SolanaCluster, signal?: AbortSignal, transport?: typeof fetch): Promise<DfxPosition> {
  if (cluster !== DFX_SCOPE.cluster) return {state: 'unsupported'};
  try {
    const rpc = createSolanaRpc(cluster, signal, transport);
    await rpc.verifyCluster();
    return evaluateDfxPosition(wallet, cluster, await rpc.readDfxPosition(wallet));
  } catch {return {state: 'incomplete', reason: 'unverified_reads'};}
}
