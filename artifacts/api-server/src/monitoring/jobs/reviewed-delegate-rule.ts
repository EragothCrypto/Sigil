import { createHash, verify, type KeyObject } from 'node:crypto';
import { getBase58Encoder } from '@solana/kit';
import { validSolanaAddress } from '../chains/solana/wallet-state.js';

const base58 = getBase58Encoder();
const reviewKeyId = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export type SignedDelegateRule = {keyId: string; payload: Uint8Array; signature: Uint8Array};
export type DelegateReview = {keyId: string; digest: string; reviewedAt: string; primarySource: string; transactions: string[]};
type ReviewedRevision = {id: string; cluster: 'mainnet-beta'; sequence: string; state: 'confirmed' | 'retracted'; delegates: string[]};

function plain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function verifyReviewedDelegateRule(envelope: SignedDelegateRule, keys: ReadonlyMap<string, KeyObject>, now = Date.now()):
  {revision: ReviewedRevision; review: DelegateReview} {
  const {keyId, payload, signature} = envelope;
  const key = reviewKeyId.test(keyId) ? keys.get(keyId) : undefined;
  if (!key || key.type !== 'public' || key.asymmetricKeyType !== 'ed25519' || !(payload instanceof Uint8Array) ||
      payload.length > 8192 || !(signature instanceof Uint8Array) || signature.length !== 64 || !verify(null, payload, key, signature)) {
    throw new Error('delegate_review_signature_refused');
  }
  let data: unknown;
  try {data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(payload));} catch {throw new Error('invalid_delegate_review');}
  if (!plain(data) || Object.keys(data).length !== 9 || data.schema !== 'sigil-reviewed-delegate-v1' || data.cluster !== 'mainnet-beta' ||
      typeof data.id !== 'string' || !reviewKeyId.test(data.id) || typeof data.sequence !== 'string' ||
      (data.state !== 'confirmed' && data.state !== 'retracted') || !Array.isArray(data.delegates) || data.delegates.length > 100 ||
      (data.state === 'confirmed') !== (data.delegates.length > 0) || !data.delegates.every(validSolanaAddress) ||
      new Set(data.delegates).size !== data.delegates.length || typeof data.reviewedAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(data.reviewedAt) ||
      typeof data.primarySource !== 'string' || data.primarySource.length > 512 || !Array.isArray(data.transactions) ||
      data.transactions.length < 1 || data.transactions.length > 5 || new Set(data.transactions).size !== data.transactions.length) {
    throw new Error('invalid_delegate_review');
  }
  try {
    const time = Date.parse(data.reviewedAt);
    if (new Date(time).toISOString() !== data.reviewedAt || time > now || time < now - 30 * 86_400_000) throw new Error();
    const source = new URL(data.primarySource);
    if (source.protocol !== 'https:' || source.username || source.password || source.search || source.hash) throw new Error();
    if (!data.transactions.every(item => typeof item === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(item) && base58.encode(item).length === 64)) throw new Error();
  } catch {throw new Error('invalid_delegate_review');}

  const review: DelegateReview = {keyId, digest: createHash('sha256').update(payload).digest('hex'), reviewedAt: data.reviewedAt,
    primarySource: data.primarySource, transactions: data.transactions};
  return {revision: {id: data.id, sequence: data.sequence, state: data.state, cluster: 'mainnet-beta' as const,
    delegates: data.delegates}, review};
}
