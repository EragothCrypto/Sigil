import { LEGACY_TOKEN_PROGRAM, type SolanaCluster, type SolanaReport } from './solana-report';

type Scope = {wallet: string; cluster: SolanaCluster};
type Severity = 'low' | 'medium' | 'high' | 'critical';
type DelegateMatch = Pick<SolanaReport['delegates'][number], 'account' | 'mint' | 'delegate' | 'delegatedRaw' | 'spendableRaw'>;
type Match = DelegateMatch | {account: string; owner: string};

// The caller must obtain this revision from a reviewed registry, never from a wallet or an imported archive.
export type ReviewedSolanaRevision = {
  id: string;
  sequence: number;
  cluster: SolanaCluster;
  lifecycle: 'suspected' | 'confirmed' | 'mitigated' | 'resolved' | 'retracted';
  severity: Severity;
  reviewedAt: number;
  validUntil: number;
} & ({policy: 'legacy-spl-delegate-v1'; delegates: readonly string[]} |
  {policy: 'wallet-owner-v1'; account: string; owner: string});

type Known = {status: 'no_exposure_found' | 'exposure_found'; severity: Severity; matches: Match[]; predicateKey: string; sequence: number};
type UnknownReason = 'revision_invalid' | 'revision_conflict' | 'revision_unconfirmed' | 'snapshot_unavailable' |
  'snapshot_incompatible' | 'legacy_coverage_incomplete' | 'owner_evidence_incomplete' | 'snapshot_stale' | 'snapshot_out_of_order' | 'snapshot_conflict';

export type ExposureProjection = Scope & {
  threatId: string;
  sequence: number;
  revisionKey: string;
  policy: ReviewedSolanaRevision['policy'];
  slot: number | null;
  snapshotKey: string | null;
  everExposed: boolean;
  claimRetracted: boolean;
  lastKnown: Known | null;
} & (
  | {status: 'unknown'; reason: UnknownReason}
  | {status: 'retracted'}
  | {status: Known['status']; matches: Match[]}
);

type TransitionKind = 'opened' | 'reopened' | 'worsened' | 'improved' | 'changed' | 'resolved' | 'corrected' | 'retracted';
type Transition = {id: string; kind: TransitionKind; cause: 'registry_revision' | 'snapshot'; slot: number | null; sequence: number; policy: ReviewedSolanaRevision['policy']};
const rank: Record<Severity, number> = {low: 0, medium: 1, high: 2, critical: 3};
const revisionLifecycles = ['suspected', 'confirmed', 'mitigated', 'resolved', 'retracted'];
const addressPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_SNAPSHOT_AGE_MS = 120000;

function changeKind(previous: Known | null, next: Known, everExposed: boolean): TransitionKind | null {
  if (next.status === 'no_exposure_found') {
    if (previous?.status !== 'exposure_found') return null;
    return previous.predicateKey !== next.predicateKey ? 'corrected' : 'resolved';
  }
  if (previous?.status !== 'exposure_found') return everExposed ? 'reopened' : 'opened';
  const severityChange = rank[next.severity] - rank[previous.severity];
  if (severityChange) return severityChange > 0 ? 'worsened' : 'improved';
  if (JSON.stringify(previous.matches) === JSON.stringify(next.matches)) return null;
  if (previous.matches.some(m => 'owner' in m) || next.matches.some(m => 'owner' in m)) return 'changed';
  const key = (m: DelegateMatch) => JSON.stringify([m.account, m.mint, m.delegate]);
  const legacy = (matches: Match[]) => matches.filter((m): m is DelegateMatch => 'delegate' in m);
  const before = new Map(legacy(previous.matches).map(m => [key(m), m]));
  const after = new Map(legacy(next.matches).map(m => [key(m), m]));
  let increase = false;
  let decrease = false;
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id);
    const b = after.get(id);
    if (!a || (b && BigInt(b.spendableRaw) > BigInt(a.spendableRaw))) increase = true;
    if (!b || (a && BigInt(b.spendableRaw) < BigInt(a.spendableRaw))) decrease = true;
  }
  return increase === decrease ? 'changed' : increase ? 'worsened' : 'improved';
}

export function advanceSolanaExposure(
  previous: ExposureProjection | null,
  scope: Scope,
  revision: ReviewedSolanaRevision,
  snapshot: SolanaReport | null,
  now: number,
): {state: ExposureProjection; event: Transition | null} {
  const prior = previous?.threatId === revision.id && previous.wallet === scope.wallet &&
    previous.cluster === scope.cluster ? previous : null;
  const base = {
    ...scope, threatId: revision.id, sequence: prior?.sequence ?? 0, revisionKey: prior?.revisionKey ?? '',
    policy: prior?.policy ?? revision.policy,
    slot: prior?.slot ?? null, snapshotKey: prior?.snapshotKey ?? null,
    everExposed: prior?.everExposed ?? false, lastKnown: prior?.lastKnown ?? null,
    claimRetracted: prior?.claimRetracted ?? false,
  };
  const unknown = (reason: UnknownReason) => ({state: {...base, status: 'unknown' as const, reason}, event: null});
  if (!Number.isFinite(now) || revision.cluster !== scope.cluster ||
      !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(revision.id) || !Number.isSafeInteger(revision.sequence) || revision.sequence < 1 ||
      !Number.isFinite(revision.reviewedAt) || !Number.isFinite(revision.validUntil) || revision.reviewedAt > now ||
      revision.reviewedAt >= revision.validUntil || !Object.hasOwn(rank, revision.severity) ||
      !revisionLifecycles.includes(revision.lifecycle)) {
    return unknown('revision_invalid');
  }
  if (prior && revision.policy !== prior.policy) return unknown('revision_conflict');
  if (revision.policy !== 'legacy-spl-delegate-v1' && revision.policy !== 'wallet-owner-v1') return unknown('revision_invalid');
  if (revision.policy === 'legacy-spl-delegate-v1' ? !Array.isArray(revision.delegates) || revision.delegates.length > 100 ||
      (revision.lifecycle === 'confirmed' && !revision.delegates.length) || revision.delegates.some(d => !addressPattern.test(d))
    : !addressPattern.test(revision.account) || !addressPattern.test(revision.owner)) return unknown('revision_invalid');
  if (prior && revision.sequence < prior.sequence) return {state: prior, event: null};
  if (revision.validUntil <= now) return unknown('revision_invalid');
  const delegates = revision.policy === 'legacy-spl-delegate-v1' ? [...new Set(revision.delegates)].sort() : [];
  const predicateKey = JSON.stringify(revision.policy === 'wallet-owner-v1'
    ? [revision.policy, revision.account, revision.owner] : [revision.policy, delegates]);
  const revisionKey = JSON.stringify([revision.lifecycle, revision.severity, predicateKey, revision.reviewedAt, revision.validUntil]);
  if (prior && revision.sequence === prior.sequence && revisionKey !== prior.revisionKey) return unknown('revision_conflict');
  base.sequence = revision.sequence;
  base.revisionKey = revisionKey;

  const cause = prior?.lastKnown?.sequence !== revision.sequence ? 'registry_revision' : 'snapshot';
  const transition = (kind: TransitionKind, eventCause: Transition['cause'] = cause): Transition => ({
    id: JSON.stringify([scope.cluster, scope.wallet, revision.id, revision.sequence, base.slot, kind]),
    kind, cause: eventCause, sequence: revision.sequence, slot: base.slot, policy: revision.policy,
  });
  if (revision.lifecycle === 'retracted') {
    // Retraction changes the claim's provenance. No change in wallet permissions is inferred.
    const event = !base.claimRetracted && base.lastKnown?.status === 'exposure_found'
      ? transition('retracted', 'registry_revision') : null;
    return {state: {...base, status: 'retracted', claimRetracted: true}, event};
  }
  if (revision.lifecycle !== 'confirmed') return unknown('revision_unconfirmed');
  if (!snapshot) return unknown('snapshot_unavailable');
  if (snapshot.wallet !== scope.wallet || snapshot.cluster !== scope.cluster || snapshot.commitment !== 'finalized' ||
      snapshot.reportVersion !== 'solana-manual-v1') return unknown('snapshot_incompatible');
  const observedAt = Date.parse(snapshot.generatedAt);
  if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > MAX_SNAPSHOT_AGE_MS) return unknown('snapshot_stale');
  let slot: number;
  let snapshotKey: string;
  let matches: Match[];
  if (revision.policy === 'wallet-owner-v1') {
    const observed = snapshot.walletOwner;
    if (observed?.status !== 'observed' || observed.account !== scope.wallet || observed.slot === null ||
        !Number.isSafeInteger(observed.slot) || observed.slot < 0 || !observed.owner || !addressPattern.test(observed.owner)) {
      return unknown('owner_evidence_incomplete');
    }
    const relation = {account: observed.account, owner: observed.owner};
    slot = observed.slot;
    snapshotKey = JSON.stringify([snapshot.reportVersion, relation]);
    matches = observed.account === revision.account && observed.owner === revision.owner ? [relation] : [];
  } else {
    const legacy = snapshot.coverage.find(item => item.program === LEGACY_TOKEN_PROGRAM);
    if (!legacy || legacy.status !== 'complete' || legacy.slot === null || !Number.isSafeInteger(legacy.slot) || legacy.slot < 0) {
      return unknown('legacy_coverage_incomplete');
    }
    const permissions = snapshot.delegates.map(({account, mint, delegate, delegatedRaw, spendableRaw}) =>
      ({account, mint, delegate, delegatedRaw, spendableRaw})).sort((a, b) => a.account < b.account ? -1 : a.account > b.account ? 1 : 0);
    slot = legacy.slot;
    snapshotKey = JSON.stringify([snapshot.reportVersion, permissions]);
    const affected = new Set(delegates);
    matches = permissions.filter(item => affected.has(item.delegate));
  }
  if (base.slot !== null && slot < base.slot) return unknown('snapshot_out_of_order');
  if (base.slot === slot && base.snapshotKey !== snapshotKey) return unknown('snapshot_conflict');
  base.slot = slot;
  base.snapshotKey = snapshotKey;
  const next: Known = {status: matches.length ? 'exposure_found' : 'no_exposure_found', severity: revision.severity, matches, predicateKey, sequence: revision.sequence};
  const kind = changeKind(base.claimRetracted ? null : base.lastKnown, next, base.everExposed);
  return {state: {...base, status: next.status, matches, lastKnown: next, claimRetracted: false, everExposed: base.everExposed || !!matches.length},
    event: kind ? transition(kind) : null};
}
