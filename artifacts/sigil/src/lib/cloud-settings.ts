import type { WatchlistEntry, WatchlistNetwork } from './watchlist';

export const CLOUD_CONSENT_VERSION = 'cloud-watch-v1';
export const CLOUD_SELECTION_LIMIT = 20;
const chainIds: Record<WatchlistNetwork, string> = {
  mainnet: 'eip155:1', optimism: 'eip155:10', bsc: 'eip155:56', polygon: 'eip155:137',
  base: 'eip155:8453', arbitrum: 'eip155:42161', sepolia: 'eip155:11155111',
};
export const CLOUD_CHAINS = [
  ['eip155:1', 'Ethereum'], ['eip155:10', 'Optimism'], ['eip155:56', 'BNB Chain'], ['eip155:137', 'Polygon'],
  ['eip155:8453', 'Base'], ['eip155:42161', 'Arbitrum'], ['eip155:11155111', 'Sepolia'],
  ['solana:mainnet-beta', 'Solana Mainnet'], ['solana:devnet', 'Solana Devnet'],
] as const;

export type CloudWatchInput = {chain: string; address: string; label: string};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function cloudImport(watches: CloudWatchInput[], affirmed: boolean, version: string) {
  if (!affirmed || version !== CLOUD_CONSENT_VERSION || !watches.length || watches.length > CLOUD_SELECTION_LIMIT) return null;
  const payload: CloudWatchInput[] = [];
  const seen = new Set<string>();
  for (const watch of watches) {
    if (!CLOUD_CHAINS.some(([chain]) => chain === watch.chain) || /[\u0000-\u001f\u007f]/.test(watch.label)) return null;
    const label = watch.label.trim();
    let address = watch.address.trim();
    if (!label || label.length > 80) return null;
    if (watch.chain.startsWith('eip155:')) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return null;
      address = address.toLowerCase();
    } else if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return null;
    const key = `${watch.chain}:${address}`;
    if (seen.has(key)) return null;
    seen.add(key);
    payload.push({chain: watch.chain, address, label});
  }
  return {consent: {affirmed: true, version: CLOUD_CONSENT_VERSION}, watches: payload};
}

export function localCloudWatch(entry: WatchlistEntry): CloudWatchInput {
  return {chain: chainIds[entry.network], address: entry.address, label: entry.label};
}

export function selectedCloudImport(entries: WatchlistEntry[], ids: ReadonlySet<string>, affirmed: boolean, version: string) {
  const watches = entries.filter(entry => ids.has(entry.id)).map(localCloudWatch);
  return watches.length === ids.size ? cloudImport(watches, affirmed, version) : null;
}

export class CloudRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) { super('cloud_request_failed'); }
}

type Path = '/session' | '/preferences' | '/monitoring' | '/monitoring/watches' | '/watches' | '/watches/import' | '/logout' | '/export' | '/account/erase' | '/entitlements';
type RequestOptions = {method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; watchId?: string; csrf?: string; body?: unknown; signal?: AbortSignal;
  monitoringExport?: boolean; inbox?: 'watch' | 'ack' | 'export'; dfx?: 'watch' | 'capture' | 'export'; evmPermissions?: boolean};

export async function cloudRequest(path: Path, {method = 'GET', watchId, csrf, body, signal, monitoringExport = false, inbox, dfx, evmPermissions}: RequestOptions = {}) {
  if (evmPermissions && (inbox || dfx || monitoringExport || path !== '/monitoring/watches' || method !== 'GET' || body !== undefined)) {
    throw new Error('invalid_cloud_evm_permissions');
  }
  if (monitoringExport && (path !== '/monitoring/watches' || method !== 'POST')) throw new Error('invalid_cloud_export');
  if (inbox && (monitoringExport || path !== '/monitoring/watches' ||
      (inbox === 'watch' ? method !== 'GET' && method !== 'PATCH' : !['ack','export'].includes(inbox) || method !== 'POST'))) throw new Error('invalid_cloud_inbox');
  if (dfx && (inbox || monitoringExport || path !== '/monitoring/watches' ||
      (dfx === 'watch' ? method !== 'GET' && method !== 'PATCH' : !['capture','export'].includes(dfx) || method !== 'POST'))) throw new Error('invalid_cloud_dfx');
  if (path === '/monitoring/watches' && (watchId === undefined || (!monitoringExport && !inbox && !dfx && method !== 'GET'))) throw new Error('invalid_cloud_watch_id');
  if (watchId !== undefined && ((path !== '/watches' && path !== '/monitoring/watches') || !uuid.test(watchId))) {
    throw new Error('invalid_cloud_watch_id');
  }
  if (method !== 'GET' && !csrf) throw new Error('missing_cloud_csrf');
  const suffix = evmPermissions ? '/evm-permissions' : dfx ? '/protocols/drift-dfx' + (dfx === 'watch' ? '' : '/' + dfx)
    : inbox === 'ack' ? '/inbox/ack' : inbox === 'export' ? '/inbox/export' : inbox === 'watch' ? '/inbox' : monitoringExport ? '/export' : '';
  const deadline = AbortSignal.timeout(dfx === 'capture' ? 27000 : 8000);
  const response = await fetch('/cloud/api' + path + (watchId === undefined ? '' : '/' + watchId) + suffix, {
    method,
    credentials: 'same-origin',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: {...(csrf ? {'X-Sigil-Csrf': csrf} : {}), ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (!response.ok) {
    const detail: unknown = response.headers.get('content-type')?.startsWith('application/json')
      ? await response.json().catch(() => null) : null;
    const code = detail && typeof detail === 'object' && 'error' in detail && typeof detail.error === 'string'
      ? detail.error : undefined;
    throw new CloudRequestError(response.status, code);
  }
  if (response.status !== 204 && !response.headers.get('content-type')?.startsWith('application/json')) {
    throw new Error('invalid_cloud_response');
  }
  return response;
}
