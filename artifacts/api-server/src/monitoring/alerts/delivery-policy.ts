// Provider-free P13 policy. No transport, destination data, or scheduler.
const minute = 60_000;
const day = 24 * 60 * minute;
const maxAttempts = 3;
const noticeKinds = ['match_observed', 'match_changed', 'match_no_longer_observed',
  'attribution_corrected', 'rule_retracted'] as const;

type QuietHours = {timeZone: string; startMinute: number; endMinute: number};
type Job = {phase: 'initial' | 'reminder'; attempts: number; dueAt: number; expiresAt: number};
type Context = {enabled: boolean; optedIn: boolean; destinationCurrent: boolean; current: boolean;
  comparableFresh: boolean; acknowledged: boolean; critical: boolean; allowCriticalOverride: boolean;
  allowReminder: boolean; kind: typeof noticeKinds[number]; quietHours: QuietHours | null};
type Decision = {action: 'cancel'} | {action: 'wait'; dueAt: number} | {action: 'attempt'};
type Settlement = {state: 'accepted'; deliveredAt: number; reminder?: Job} | {state: 'retry'; job: Job}
  | {state: 'failed'; reason: 'unknown' | 'rejected_permanently' | 'retry_limit' | 'expired' | 'not_due'};

function validTime(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

function validJob(job: Job) {
  return (job.phase === 'initial' || job.phase === 'reminder') && Number.isInteger(job.attempts) &&
    job.attempts >= 0 && job.attempts < maxAttempts && validTime(job.dueAt) && validTime(job.expiresAt) &&
    job.expiresAt > job.dueAt && job.expiresAt - job.dueAt <= 3 * day;
}

export function nextAllowedAt(now: number, quiet: QuietHours | null): number | null {
  if (!validTime(now)) return null;
  if (quiet === null) return now;
  const {timeZone, startMinute: start, endMinute: end} = quiet;
  if (typeof timeZone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+/-]{0,79}$/.test(timeZone) ||
    ![start, end].every(part => Number.isInteger(part) && part >= 0 && part < 1440) || start === end) return null;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-GB', {timeZone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23'});
  } catch {return null;}
  // Walk real UTC minutes rather than construct a local time that may not exist or may occur twice.
  const boundary = (Math.floor(now / minute) + 1) * minute;
  for (let i = 0; i <= 25 * 60; i++) {
    const instant = i === 0 ? now : boundary + (i - 1) * minute;
    if (!validTime(instant)) return null;
    const parts = format.formatToParts(instant);
    const wall = Number(parts.find(part => part.type === 'hour')?.value) * 60 +
      Number(parts.find(part => part.type === 'minute')?.value);
    if (!Number.isInteger(wall)) return null;
    const quietNow = start < end ? wall >= start && wall < end : wall >= start || wall < end;
    if (!quietNow) return instant;
  }
  return null;
}

function canRemind(context: Context) {
  return context.allowReminder === true && context.critical === true && context.acknowledged === false &&
    (context.kind === 'match_observed' || context.kind === 'match_changed');
}

export function decideSyntheticDelivery(job: Job, context: Context, now: number): Decision {
  const cancel = {action: 'cancel'} as const;
  if (!validJob(job) || !validTime(now) || now >= job.expiresAt ||
    context.enabled !== true || context.optedIn !== true || context.destinationCurrent !== true || context.current !== true ||
    !noticeKinds.includes(context.kind) || (context.kind !== 'rule_retracted' && context.comparableFresh !== true) ||
    (job.phase === 'reminder' && !canRemind(context))) return cancel;
  const earliest = Math.max(now, job.dueAt);
  const allowed = nextAllowedAt(earliest, context.quietHours);
  if (allowed === null) return cancel;
  const override = job.phase === 'initial' && job.attempts === 0 && context.critical === true &&
    context.allowCriticalOverride === true && (context.kind === 'match_observed' || context.kind === 'match_changed');
  const dueAt = override ? earliest : allowed;
  if (dueAt >= job.expiresAt) return cancel;
  return dueAt > now ? {action: 'wait', dueAt} : {action: 'attempt'};
}

// 'rejected_temporarily' means the attempt was definitively not accepted.
// Ambiguous outcomes are visible failures, never automatic retries.
export function settleSyntheticAttempt(job: Job, outcome: string, now: number, context?: Context): Settlement {
  if (!validJob(job) || !validTime(now) || now < job.dueAt) return {state: 'failed', reason: 'not_due'};
  if (outcome === 'accepted') {
    const accepted = {state: 'accepted', deliveredAt: now} as const;
    const dueAt = now + day;
    if (job.phase === 'initial' && context && canRemind(context) && dueAt < job.expiresAt) {
      return {...accepted, reminder: {phase: 'reminder', attempts: 0, dueAt, expiresAt: job.expiresAt}};
    }
    return accepted;
  }
  if (outcome === 'rejected_permanently') return {state: 'failed', reason: 'rejected_permanently'};
  if (outcome !== 'rejected_temporarily') return {state: 'failed', reason: 'unknown'};
  const attempts = job.attempts + 1;
  if (attempts >= maxAttempts) return {state: 'failed', reason: 'retry_limit'};
  const dueAt = now + (attempts === 1 ? 5 : 30) * minute;
  return dueAt < job.expiresAt
    ? {state: 'retry', job: {...job, attempts, dueAt}}
    : {state: 'failed', reason: 'expired'};
}
