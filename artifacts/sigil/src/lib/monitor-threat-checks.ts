import type { ExposureProjection } from './solana-exposure-transition';
import type { SolanaCluster, SolanaReport } from './solana-report';
import type { RegistryRevision } from './solana-threat-registry';

type Scope = {wallet: string; cluster: SolanaCluster};
type RuleResult = {
  id: string;
  title: string;
  policy: RegistryRevision['policy'];
  sequence: number;
  sources: readonly string[];
  status: ExposureProjection['status'];
  slot: number | null;
};
export type ThreatCheck = Scope & {
  status: 'ready' | 'unavailable';
  evaluatedAt: number;
  evidenceAt: number | null;
  expiresAt: number | null;
  rules: readonly RuleResult[];
};
const MAX_CHECKS = 20;
const SESSION_AGE_MS = 60 * 60 * 1000;
const FRESHNESS_MS = 120000;
let checks: readonly ThreatCheck[] = [];

export function summarizeThreatCheck(
  scope: Scope, status: ThreatCheck['status'], revisions: RegistryRevision[],
  projections: ReadonlyMap<string, ExposureProjection>, report: SolanaReport | null, now: number,
): ThreatCheck {
  const time = report?.wallet === scope.wallet && report.cluster === scope.cluster ? Date.parse(report.generatedAt) : NaN;
  const evidenceAt = Number.isFinite(time) && time <= now ? time : null;
  const rules = status === 'ready' ? revisions.filter(rule => rule.cluster === scope.cluster) : [];
  const results = rules.map((rule): RuleResult => {
    const outcome = projections.get(rule.id);
    const bound = outcome?.wallet === scope.wallet && outcome.cluster === scope.cluster &&
      outcome.sequence === rule.sequence && outcome.policy === rule.policy && outcome.threatId === rule.id;
    const available = bound && (outcome.status === 'retracted' || (evidenceAt !== null &&
      now - evidenceAt < FRESHNESS_MS && now < rule.validUntil && outcome.status !== 'unknown' &&
      outcome.slot !== null && Number.isSafeInteger(outcome.slot) && outcome.slot >= 0));
    return {id: rule.id, title: rule.title, policy: rule.policy, sequence: rule.sequence, sources: [...rule.sources],
      status: available ? outcome.status : 'unknown', slot: available ? outcome.slot : null};
  });
  return {
    ...scope, status, evaluatedAt: now, evidenceAt, rules: results,
    expiresAt: rules.length && evidenceAt !== null ? Math.min(evidenceAt + FRESHNESS_MS, ...rules.map(rule => rule.validUntil)) : null,
  };
}

export function recordThreatCheck(check: ThreatCheck) {
  const same = (item: ThreatCheck) => item.wallet === check.wallet && item.cluster === check.cluster;
  if (checks.some(item => same(item) && item.evaluatedAt > check.evaluatedAt)) return;
  checks = [check, ...checks.filter(item => !same(item) && check.evaluatedAt - item.evaluatedAt < SESSION_AGE_MS)].slice(0, MAX_CHECKS);
}

export function getThreatChecks(now = Date.now()) {
  return checks.filter(check => now < check.evaluatedAt + SESSION_AGE_MS);
}

export function threatCheckView(check: ThreatCheck, now: number) {
  if (check.status === 'unavailable') return {status: 'unavailable', matches: null, nonmatches: null, unknown: null} as const;
  if (!check.rules.length) return {status: 'unchecked', matches: null, nonmatches: null, unknown: null} as const;
  if (check.expiresAt !== null && now >= check.expiresAt) return {status: 'stale', matches: null, nonmatches: null, unknown: null} as const;
  const matches = check.rules.filter(rule => rule.status === 'exposure_found').length;
  const nonmatches = check.rules.filter(rule => rule.status === 'no_exposure_found').length;
  const unknown = check.rules.length - matches - nonmatches;
  return {status: unknown > 0 ? 'partial' : matches > 0 ? 'review' : 'checked', matches, nonmatches, unknown} as const;
}
