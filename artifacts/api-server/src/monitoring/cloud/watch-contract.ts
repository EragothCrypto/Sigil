import { address } from '@solana/kit';

export const CLOUD_WATCH_CONSENT_VERSION = 'cloud-watch-v1';
const evmChains = new Set(['eip155:1', 'eip155:10', 'eip155:56', 'eip155:137', 'eip155:8453', 'eip155:42161', 'eip155:11155111']);
const solanaChains = new Set(['solana:mainnet-beta', 'solana:devnet']);
export const MAX_WATCH_SELECTION = 20;
export const MAX_CLOUD_WATCHES = 100;

export type WatchInput = Readonly<{chain: string; address: string; label: string}>;
export type WatchSelection = Readonly<{consentVersion: typeof CLOUD_WATCH_CONSENT_VERSION; watches: readonly WatchInput[]}>;
export type WatchOrder = 'recent' | 'label';

function exactRecord(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function parseWatchOrder(value: unknown): WatchOrder | null {
  if (!exactRecord(value, ['watchOrder'])) return null;
  return value.watchOrder === 'recent' || value.watchOrder === 'label' ? value.watchOrder : null;
}

export function parseWatchLabel(value: unknown) {
  if (typeof value !== 'string' || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const label = value.trim();
  return label.length > 0 && label.length <= 80 ? label : null;
}

export function parseWatchSelection(value: unknown): WatchSelection | null {
  if (!exactRecord(value, ['consent', 'watches']) ||
      !exactRecord(value.consent, ['affirmed', 'version']) || value.consent.affirmed !== true ||
      value.consent.version !== CLOUD_WATCH_CONSENT_VERSION || !Array.isArray(value.watches) ||
      value.watches.length < 1 || value.watches.length > MAX_WATCH_SELECTION) return null;
  const watches: WatchInput[] = [];
  const seen = new Set<string>();
  for (const watch of value.watches) {
    if (!exactRecord(watch, ['chain', 'address', 'label']) ||
        typeof watch.chain !== 'string' || typeof watch.address !== 'string') return null;
    const label = parseWatchLabel(watch.label);
    if (label === null) return null;
    let normalized: string;
    if (evmChains.has(watch.chain) && /^0x[0-9a-fA-F]{40}$/.test(watch.address)) {
      normalized = watch.address.toLowerCase();
    } else if (solanaChains.has(watch.chain) && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(watch.address)) {
      try { normalized = address(watch.address); }
      catch { return null; }
      if (normalized !== watch.address) return null;
    } else return null;
    const key = `${watch.chain}:${normalized}`;
    if (seen.has(key)) return null;
    seen.add(key);
    watches.push({chain: watch.chain, address: normalized, label});
  }
  return {consentVersion: CLOUD_WATCH_CONSENT_VERSION, watches};
}
