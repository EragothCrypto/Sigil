import { cloudAccountId } from '../cloud/account-transaction.js';

type Transition = {
  watchId: string;
  cluster: 'devnet' | 'mainnet-beta';
  ruleId: string;
  version: string;
  kind: 'opened' | 'changed' | 'no_longer_observed' | 'corrected' | 'retracted';
  status: 'matched' | 'not_observed' | 'retracted';
  superseded: boolean;
};
type Eligibility = {
  watchAuthorized: boolean;
  inboxOptIn: boolean;
  revisionCurrent: boolean;
  comparableFresh: boolean;
  previouslyShown: boolean;
};
type AlertKind = 'match_observed' | 'match_changed' | 'match_no_longer_observed' | 'attribution_corrected' | 'rule_retracted';
type Decision = {action: 'skip'} | {action: 'record'; key: string; kind: AlertKind};

// The future inbox writer must derive eligibility from storage in the same transaction as insertion.
export function decidePrivateAlert(event: Transition, eligibility: Eligibility): Decision {
  const skip = {action: 'skip'} as const;
  if (eligibility.watchAuthorized !== true || eligibility.inboxOptIn !== true || eligibility.revisionCurrent !== true ||
      event.superseded !== false || typeof event.watchId !== 'string' || !cloudAccountId.test(event.watchId) ||
      !['devnet', 'mainnet-beta'].includes(event.cluster) ||
      typeof event.ruleId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(event.ruleId) ||
      typeof event.version !== 'string' || !/^[1-9][0-9]{0,18}$/.test(event.version) ||
      BigInt(event.version) > 9223372036854775807n) return skip;

  const key = `${event.watchId}:${event.cluster}:${event.ruleId}:${event.version}`;
  const record = (kind: AlertKind): Decision => ({action: 'record', key, kind});
  if (event.kind === 'retracted') {
    return event.status === 'retracted' && eligibility.previouslyShown === true ? record('rule_retracted') : skip;
  }
  if (eligibility.comparableFresh !== true) return skip;
  if (event.kind === 'opened') return event.status === 'matched' ? record('match_observed') : skip;
  if (eligibility.previouslyShown !== true) return skip;
  if (event.kind === 'changed' && event.status === 'matched') return record('match_changed');
  if (event.kind === 'no_longer_observed' && event.status === 'not_observed') return record('match_no_longer_observed');
  if (event.kind === 'corrected' && event.status === 'not_observed') return record('attribution_corrected');
  return skip;
}
