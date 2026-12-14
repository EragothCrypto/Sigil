import {isSignature} from '@solana/kit';
import {validSolanaAddress} from './wallet-state.js';

type Cursor = {signature: string; slot: number};
type Entry = Cursor & {succeeded: boolean};
type Invocation = {state: 'incomplete' | 'not_observed'} | {state: 'observed'; invocation: 'top_level' | 'inner'};
type Gap = 'page_unavailable' | 'page_invalid' | 'page_budget' | 'receipt_unavailable' | 'receipt_budget';
type HistoryReader = {readHistoryPage(wallet: string, limit: number, before?: string): Promise<unknown>;
  readHistoryReceipt(signature: string): Promise<unknown>};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const slot = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const sig = (value: unknown): value is string => typeof value === 'string' && value.length >= 64 && value.length <= 88 && isSignature(value);
const validError = (value: unknown) => value === null || (typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value)) || record(value);

export function parseFinalizedHistoryPage(value: unknown, limit: number, before?: Cursor) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !Array.isArray(value) || value.length > limit ||
      (before && (!sig(before.signature) || !slot(before.slot)))) return null;
  const seen = new Set<string>(before ? [before.signature] : []);
  const entries: Entry[] = [];
  let maxSlot = before?.slot ?? Number.MAX_SAFE_INTEGER;
  for (const item of value) {
    if (!record(item) || !sig(item.signature) || !slot(item.slot) || item.slot > maxSlot || seen.has(item.signature) ||
      item.confirmationStatus !== 'finalized' || !validError(item.err)) return null;
    seen.add(item.signature);
    maxSlot = item.slot;
    entries.push({signature: item.signature, slot: item.slot, succeeded: item.err === null});
  }
  const last = entries.at(-1);
  // No next cursor means the bounded query returned a short page, not an archival completeness guarantee.
  return {entries, next: last && entries.length === limit ? {signature: last.signature, slot: last.slot} : null};
}

export function inspectFinalizedInvocation(value: unknown, expected: Cursor & {wallet: string; program: string}): Invocation {
  const incomplete = {state: 'incomplete'} as const;
  const notObserved = {state: 'not_observed'} as const;
  if (!sig(expected.signature) || !slot(expected.slot) || !validSolanaAddress(expected.wallet) || !validSolanaAddress(expected.program) ||
    !record(value) || value.slot !== expected.slot || !record(value.transaction) || !record(value.meta) || !validError(value.meta.err)) return incomplete;
  const {signatures, message} = value.transaction;
  if (!Array.isArray(signatures) || signatures[0] !== expected.signature || !record(message) ||
    !Array.isArray(message.accountKeys) || message.accountKeys.length > 256 ||
    !Array.isArray(message.instructions) || message.instructions.length > 128) return incomplete;
  if (value.meta.err !== null) return notObserved;
  const keys = new Set<string>();
  let walletSigned = false;
  for (const key of message.accountKeys) {
    if (!record(key) || !validSolanaAddress(key.pubkey) || typeof key.signer !== 'boolean' || keys.has(key.pubkey)) return incomplete;
    keys.add(key.pubkey);
    if (key.pubkey === expected.wallet) walletSigned = key.signer;
  }
  if (!walletSigned) return notObserved;
  function check(instructions: unknown[]): 'match' | 'none' | 'incomplete' {
    let match = false;
    for (const ix of instructions) {
      if (!record(ix) || !validSolanaAddress(ix.programId) || !keys.has(ix.programId)) return 'incomplete';
      if (ix.programId !== expected.program) continue;
      if (!Array.isArray(ix.accounts) || ix.accounts.length > 64 || !ix.accounts.every(a => validSolanaAddress(a) && keys.has(a)) ||
        typeof ix.data !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{0,4096}$/.test(ix.data)) return 'incomplete';
      if (ix.accounts.includes(expected.wallet)) match = true;
    }
    return match ? 'match' : 'none';
  }
  const top = check(message.instructions);
  if (top === 'match') return {state: 'observed', invocation: 'top_level'};
  if (top === 'incomplete' || !Array.isArray(value.meta.innerInstructions) || value.meta.innerInstructions.length > 128) return incomplete;
  const indexes = new Set<number>();
  let matched = false;
  let count = 0;
  for (const group of value.meta.innerInstructions) {
    if (!record(group) || !slot(group.index) || group.index >= message.instructions.length || indexes.has(group.index) ||
      !Array.isArray(group.instructions)) return incomplete;
    indexes.add(group.index);
    count += group.instructions.length;
    if (count > 256) return incomplete;
    const result = check(group.instructions);
    if (result === 'incomplete') return incomplete;
    if (result === 'match') matched = true;
  }
  return matched ? {state: 'observed', invocation: 'inner'} : notObserved;
}

export async function collectFinalizedHistory(scope: {wallet: string; program: string}, reader: HistoryReader) {
  if (!validSolanaAddress(scope.wallet) || !validSolanaAddress(scope.program)) throw new Error('invalid_history_scope');
  const entries: Entry[] = [];
  const gaps = new Set<Gap>();
  const seen = new Set<string>();
  const maxPages = 2; const pageSize = 2; const maxReceipts = 3;
  let pagesRead = 0;
  let next: Cursor | null = null;
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    let raw: unknown;
    try {raw = await reader.readHistoryPage(scope.wallet, pageSize, next?.signature);}
    catch {gaps.add('page_unavailable'); break;}
    const page = parseFinalizedHistoryPage(raw, pageSize, next ?? undefined);
    if (!page || page.entries.some(entry => seen.has(entry.signature))) {gaps.add('page_invalid'); break;}
    pagesRead++;
    for (const entry of page.entries) {seen.add(entry.signature); entries.push(entry);}
    next = page.next;
    if (!next) break;
    if (pagesRead === maxPages) gaps.add('page_budget');
  }
  let receiptsRead = 0;
  const observed: (Cursor & {invocation: 'top_level' | 'inner'})[] = [];
  for (const entry of entries) {
    if (!entry.succeeded) continue;
    if (receiptsRead >= maxReceipts) {gaps.add('receipt_budget'); break;}
    receiptsRead++;
    let raw: unknown;
    try {raw = await reader.readHistoryReceipt(entry.signature);}
    catch {gaps.add('receipt_unavailable'); continue;}
    const invocation = inspectFinalizedInvocation(raw, {...scope, signature: entry.signature, slot: entry.slot});
    if (invocation.state === 'incomplete') gaps.add('receipt_unavailable');
    if (invocation.state === 'observed') observed.push({signature: entry.signature, slot: entry.slot, invocation: invocation.invocation});
  }
  return {coverage: pagesRead === 0 ? 'unavailable' as const : gaps.size ? 'partial' as const : 'bounded' as const,
    pagesRead, signaturesChecked: entries.length, receiptsRead, observed, next, gaps: [...gaps]};
}
