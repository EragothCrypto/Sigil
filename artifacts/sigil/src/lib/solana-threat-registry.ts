import { z } from 'zod';

const httpsEvidence = z.string().max(500).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
});
const address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const common = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  cluster: z.enum(['mainnet-beta', 'devnet']),
  lifecycle: z.enum(['suspected', 'confirmed', 'mitigated', 'resolved', 'retracted']),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  reviewedAt: z.number().int().nonnegative(),
  validUntil: z.number().int().positive(),
  title: z.string().trim().min(1).max(150),
  reviewer: z.string().trim().min(1).max(100),
  sources: z.array(httpsEvidence).min(1).max(5),
});
const revisionSchema = z.discriminatedUnion('policy', [
  common.extend({policy: z.literal('legacy-spl-delegate-v1'), delegates: z.array(address).max(100)}).strict(),
  common.extend({
    policy: z.literal('wallet-owner-v1'), account: address, owner: address,
    incidentAt: z.number().int().nonnegative(),
    guidance: z.string().trim().min(1).max(500),
  }).strict(),
]).refine(r => r.reviewedAt < r.validUntil && (r.policy === 'legacy-spl-delegate-v1'
  ? r.lifecycle !== 'confirmed' || r.delegates.length > 0 : r.incidentAt <= r.reviewedAt));

const registrySchema = z.object({version: z.literal(1), revisions: z.array(revisionSchema).max(40)}).strict();
export type RegistryRevision = z.infer<typeof revisionSchema>;
export const MAX_REGISTRY_BYTES = 128 * 1024;

export function parseSolanaThreatRegistry(text: string): RegistryRevision[] | null {
  if (text.length > MAX_REGISTRY_BYTES) return null;
  try {
    const parsed = registrySchema.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    const {revisions} = parsed.data;
    const keys = new Set(revisions.map(r => `${r.cluster}:${r.id}`));
    return keys.size === revisions.length ? revisions : null;
  } catch {
    return null;
  }
}

export async function fetchSolanaThreatRegistry(url: string, signal: AbortSignal) {
  const response = await fetch(url, {signal, redirect: 'error', cache: 'no-store', credentials: 'omit'});
  if (!response.ok || !response.body) throw new Error('Registry unavailable.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > MAX_REGISTRY_BYTES) throw new Error('Registry exceeds limits.');
      text += decoder.decode(item.value, {stream: true});
    }
    const revisions = parseSolanaThreatRegistry(text + decoder.decode());
    if (!revisions) throw new Error('Registry could not be validated.');
    return revisions;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
