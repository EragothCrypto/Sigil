# P13 Meaningful Alerts

Accepted scope: isolated staging only, EUR 0. On 2026-11-30, Kevin explicitly deferred the optional external channel. P12 is locally accepted, but hosted recurrence and live incident admission remain unverified. Do not attach a delivery provider, configure a schedule, collect notification destinations, add signing links, or deploy.

**Local acceptance: PASS (2026-11-30).** The final `--pilot` and `--inbox-restore` PostgreSQL runs and the Chromium staging fixture (1440/390/320 px) passed. The rest of this record describes the reviewed local behavior and the separate external release gates.

1. [x] Define the private inbox transition policy and verify it with synthetic inputs.
2. [x] Persist a detached private inbox idempotently using the P12 outbox, with transactional opt-in/current-evidence checks, bounded processing, and replacement of older notices when a follow-up succeeds.
3. [x] Add tenant-bound read/acknowledgement, preferences, retention, export/erase coverage, and browser tests. Acknowledging an alert does not change the exposure.
4. [x] Group versions of the same rule in the per-watch UI without hiding the latest state or discarding individual acknowledgements.
5. [x] Verify the detached materializer in the explicitly enabled local runner; keep normal and production startup disabled.
6. [x] Exercise delivery scheduling and failure rules with synthetic inputs only.

The first policy accepts a new current, comparable match for an opted-in tenant. A changed match is informational, not necessarily worse. Follow-ups require a previously exposed inbox notice; irrelevant duplicate, superseded or incomplete evidence is silent. A current retraction corrects attribution and does not require a fresh wallet scan or claim an on-chain revocation. No missing observation resolves permissions. The composite watch/cluster/rule/version key is deterministic across retry; database uniqueness is the next checkpoint, not a guarantee provided by the policy function alone.

## Durable Materialization

`scripts/p13/001-private-inbox.sql` and `createInboxMaterializer` are exercised only by the isolated database fixture so far. The bounded manual pass examines up to 20 current candidate events at a time. It serializes the watch with the preference lock reserved for the future opt-in writer, pins the P12 rule and latest snapshot, and keeps the unique consumption marker, notice insertion and replacement in one transaction. Events predating opt-in are never backfilled. Opt-in rows and notices cascade on watch deletion; the worker cannot set preferences and the cloud app has no direct table grants. Stored older notices are not deleted when superseded. The next read endpoint must independently report stale/superseded evidence even when no newer inbox item could be emitted, and treat acknowledgement separately from exposure state.

The P12/P13 PostgreSQL `--jobs` fixture verified concurrent replay creates one logical notice, cloud role cannot read inbox tables, worker cannot mutate opt-in, a failed correction leaves the previous notice intact and retryable, a successful retry replaces it only once, and watch removal erases notices. API typecheck passed. There is still no scheduler, app route, user-facing inbox, or sender in this slice.

## Private API Access

`002-private-inbox-access.sql` and the detached store provide per-watch Devnet reads, exact opt-in/opt-out, and idempotent acknowledgement. The app role has execute grants only: the restricted definer checks the current account and watch consent, and mutations share the watch lock with materialization. Opt-out deletes notices; renewed consent does not replay pre-consent events. Read status distinguishes historical attribution, evidence requiring recheck, and current comparable evidence without letting acknowledgement alter the observation. The staged HTTP routes require an explicit private-inbox flag alongside synthetic monitoring and inherit the session, origin, no-store and CSRF boundaries. No main app mount or sender was added.

Fresh `--jobs`, HTTP regression, policy tests and API typecheck passed.

## Staging Inbox UI

The cloud settings view offers a collapsed per-watch inbox only for Devnet when the isolated API advertises the capability. It reads on demand, uses explicit opt-in/out, labels synthetic evidence, and distinguishes current, historical, and needs-recheck states from read/unread. The mutation acknowledgement waits for the API and rereads authoritative state. Closing the panel cancels pending client reads; there is no browser-side persistence or external send.

The Chromium fixture passed at 1440/390/320 px for lazy load, opt-in, acknowledge without changing needs-recheck, two export downloads, and opt-out deletion. The feature-off fixture performed zero private requests. Web and API typechecks passed.

## Local Data Lifecycle

Inbox retention uses a fixed 30-day cutoff in batches of at most 100, under a cleanup-only role. Older outbox events are ineligible for rematerialization even after cleanup. In the isolated PostgreSQL job fixture, bounded pruning preserved the recent row and inbox consent. The export is tenant-bound, requires a recent session and CSRF, and returns up to 20 retained notice records per page without raw evidence. Database controls verified pagination, retained acknowledgement, foreign-account denial and empty results after opt-out. Restore resets inbox consent and erases notices and replay markers while preserving wallet watch consent; it does not send or backfill notices.

## Grouping and Cooldown Boundary

The opened watch groups notices by network and rule. The latest retained version remains visible; older versions are collapsed with counts and retain their own verification and acknowledgement states. Chromium exercised the disclosure, independent rule visibility and exact-version acknowledgement at 1440/390/320 px.

Do not use a time-based throttle for new inbox evidence: grouping is presentation only. A future reminder cooldown applies only to optional repeated delivery of the same still-current transition, not to the first notice, changed evidence, correction or retraction. A superseded, acknowledged, opted-out or no-longer-verifiable transition must not generate a reminder. No reminders are enabled.

## Local Runner

The dedicated local pilot factory runs one batch of at most 20 Devnet candidates after correlation. The runner locks and checks both local control rows again within each materialization transaction; the regular factory does not run the materializer. The loopback PostgreSQL `--pilot` fixture verified default off, paused off, exactly one notice after explicit opt-in, no duplicate on replay, no additional RPC, and no foreign-tenant reads. No HTTP mount, scheduler or hosted worker was added.

## Synthetic Delivery Rules

The detached policy evaluates quiet hours in a named time zone at every attempt, including both folds of a repeated hour and a skipped local time. Only an explicitly permitted first critical match can bypass quiet hours. A separately opted-in reminder is eligible once after 24 hours for a still-current, comparable, unacknowledged critical match; it cannot spawn further reminders. Consent, destination version and currentness must be checked again at each attempt.

Definitive temporary rejection may retry after 5 and 30 minutes, subject to quiet hours and expiry. Permanent rejection, unknown acceptance, and exhausted attempts stop with explicit failure reasons. This is local policy evidence, not provider delivery. No real destination records, channel endpoints, sender or scheduling were added.

## Durable Local Rehearsal

`005-delivery-rehearsal.sql` is applied only by the isolated PostgreSQL harness. The schema accepts synthetic Devnet notice keys, not destination or message content. Each notice version and phase has at most one job; claiming creates an attempt in the same transaction. A stale settlement is refused, and an expired in-flight attempt is closed as unknown rather than claimed again. Claim and reap are bounded; the cloud app role cannot call them. Opt-out, inbox retention, watch deletion and account deletion use the inbox cascade. The SQL fixture verifies opt-out and account deletion, and the networkless restore proves that backed-up queued jobs and a running attempt are erased before reuse, even on repeat replay.

The multi-connection PostgreSQL fixture verifies that a second claimant skips the locked job, a new pool cannot reclaim the persisted in-flight attempt, and an expired lease remains terminal with an unknown outcome. A late settlement is observed waiting behind an actual uncommitted tenant opt-out; after commit it returns false and no attempt remains. This proves rejection of late database settlement, not cancellation of a remote send in flight.

The manual rehearsal also cancels queued work for a replaced inbox notice or a reminder whose notice was acknowledged. The database fixture verified bounded batches (1, 1, 0), no fabricated attempt for a cancelled reminder, and no mutation of an already running job. Acknowledgement does not cancel the initial attempt. This is a local queue control, not a live provider claim.

The optional local rehearsal view shows sanitized terminal failures beside their exact notice version. It requires the isolated synthetic pilot, private inbox, and explicit rehearsal read flag. The normal inbox and its export are unchanged. The PostgreSQL fixture verifies the ordinary view, owner-only read, unchanged exposure state and removal after opt-out. Chromium verified the labeled outcome at 1440/390/320 px, including after acknowledgement. The simulated outcome never means a real message was sent.

The same fixture now exercises the Express router over loopback HTTP with two real PostgreSQL-backed session cookies. It verifies unauthenticated and foreign-account denial, trusted origin and CSRF checks, private no-store headers, unchanged ordinary feed and export, and persistence of the simulated failure after acknowledgement without changing the exposure state.

The policy and the SQL rehearsal are not wired into a real channel. The fixture does not prove production send-vs-unsubscribe races, provider-side idempotency, real channel health, or destination verification. Those remain release requirements; no rehearsal role is created by the app or a production migration.

Local reproduction, from the repository root:

```powershell
node scripts/verify-p11-cloud-postgres.mjs --jobs
node scripts/verify-p11-cloud-postgres.mjs --inbox-restore
```

The first command uses a disposable loopback database; the second is offline. Neither command needs provider credentials or a test recipient.

## Deferred Follow-Up: External Delivery

The optional real-channel item was explicitly moved out of P13 local acceptance. It is deferred, not passed. Only the private inbox and provider-free rehearsal have been accepted locally. No external setup is required to keep the current baseline.

Before starting real channel work, record the owner's decision on email or Web Push, approved provider or push service, hard cost cap, test recipient ownership, and allowed staging environment. Do not request secrets or a recipient address in chat. Keep external delivery off until the following gates are separately verified:

| Gate | Required evidence |
| --- | --- |
| Recipient and consent | One-time verification of an owner-controlled test destination; version-bound per-channel consent, no default opt-in, and working unsubscribe. |
| Dispatch and failures | Provider-specific acceptance evidence, bounded retry/backoff, visible permanent/unknown failure, idempotency/fencing and cancellation before new attempts after opt-out or supersession. A message already accepted remotely cannot be represented as recalled. |
| Data lifecycle | Minimal payload, reviewed processor terms, retention, private export/erase, and inert restore; no wallet address, signing link, API key or raw provider message in external content. |
| Release and rollback | Explicit staging-only authorization and actual test-recipient drill; disable delivery without deleting private inbox or exposure evidence. A stage pass does not authorize production or unblock P12 hosting. |
