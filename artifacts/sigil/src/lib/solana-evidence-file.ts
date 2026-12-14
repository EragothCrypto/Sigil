import { z } from 'zod';
import { parseArchivedSolanaReport } from './solana-report';

export const SOLANA_EVIDENCE_MAX_BYTES = 1024 * 1024;
const envelope = z.object({
  version: z.literal('sigil-solana-evidence-v1'),
  source: z.enum(['recorded_rpc', 'synthetic_example']),
  report: z.unknown(),
}).strict();
type Source = z.infer<typeof envelope>['source'];
const encoder = new TextEncoder();
const fits = (value: string) => value.length <= SOLANA_EVIDENCE_MAX_BYTES &&
  encoder.encode(value).byteLength <= SOLANA_EVIDENCE_MAX_BYTES;

function validate(value: unknown) {
  const parsed = envelope.safeParse(value);
  if (!parsed.success) return null;
  const report = parseArchivedSolanaReport(parsed.data.report, 0, Date.now() + 60_000);
  return report ? {version: parsed.data.version, source: parsed.data.source, report} : null;
}

export function encodeSolanaEvidence(report: unknown, source: Source) {
  const file = validate({version: 'sigil-solana-evidence-v1', source, report});
  if (!file) return null;
  const json = JSON.stringify(file, null, 2);
  return fits(json) ? json : null;
}

export function decodeSolanaEvidence(text: string) {
  if (!fits(text)) return null;
  try {return validate(JSON.parse(text));}
  catch {return null;}
}

export type SolanaEvidenceFile = NonNullable<ReturnType<typeof decodeSolanaEvidence>>;
