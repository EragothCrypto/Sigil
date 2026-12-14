import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { SOLANA_CLUSTERS } from '../chains/solana/rpc.js';
import { TOKEN_2022_PROGRAM, validSolanaAddress } from '../chains/solana/wallet-state.js';

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function allowedRead(body: unknown) {
  if (typeof body !== 'string' || body.length > 2048) return false;
  let call: unknown;
  try {call = JSON.parse(body);} catch {return false;}
  if (!record(call) || Object.keys(call).length !== 4 || call.jsonrpc !== '2.0' ||
      typeof call.id !== 'number' || !Number.isInteger(call.id) || call.id < 1 || call.id > 3 || !Array.isArray(call.params)) return false;
  if (call.method === 'getGenesisHash') return call.params.length === 0;
  if (call.method !== 'getTokenAccountsByOwner' || call.params.length !== 3) return false;
  const [owner, filter, options] = call.params;
  return typeof owner === 'string' && validSolanaAddress(owner) && record(filter) && Object.keys(filter).length === 1 &&
    (filter.programId === TOKEN_PROGRAM_ADDRESS || filter.programId === TOKEN_2022_PROGRAM) &&
    record(options) && Object.keys(options).length === 2 && options.encoding === 'base64' && options.commitment === 'finalized';
}

// Both values come from operator-controlled configuration, never a request or watch record.
export function createDevnetPilotTransport({origin, endpoint}: {origin: string; endpoint: string}, request: typeof fetch = fetch): typeof fetch {
  let target: URL;
  try {
    target = new URL(endpoint);
    if (target.protocol !== 'https:' || target.origin !== origin || target.username || target.password || target.hash) {
      throw new Error();
    }
  } catch {throw new Error('invalid_pilot_rpc_config');}
  return async (input, init) => {
    if (input !== SOLANA_CLUSTERS.devnet.endpoint || init?.method !== 'POST' || !init.signal || !allowedRead(init.body)) {
      throw new Error('pilot_rpc_request_refused');
    }
    init.signal.throwIfAborted();
    try {
      return await request(target.href, {method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
        referrerPolicy: 'no-referrer', headers: {'Content-Type': 'application/json'}, body: init.body, signal: init.signal});
    } catch {throw new Error('pilot_rpc_unavailable');}
  };
}
