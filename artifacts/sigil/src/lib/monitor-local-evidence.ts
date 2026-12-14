import { importWatchlistEntries, WATCHLIST_STORAGE_KEY, type WatchlistEntry } from './watchlist';

export function readMonitorWatchlist(): {entries: WatchlistEntry[]; unavailable: boolean} {
  try {
    const raw = window.localStorage.getItem(WATCHLIST_STORAGE_KEY);
    if (raw === null) return {entries: [], unavailable: false};
    if (raw.length > 1024 * 1024) return {entries: [], unavailable: true};
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || value.length > 500) return {entries: [], unavailable: true};
    const entries = importWatchlistEntries(value);
    return {entries, unavailable: entries.length !== value.length};
  } catch { return {entries: [], unavailable: true}; }
}
