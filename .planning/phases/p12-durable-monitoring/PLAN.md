# P12 Durable Monitoring

The [canonical P12 scope](../../../docs/sigil-vnext-exposure-monitoring-roadmap.md#p12-durable-continuous-monitoring-and-threat-recorrelation) remains the acceptance target. P11 passed isolated staging; production cloud remains NO_GO. Do not enable a cron, send notifications, use customer watches, or adopt a paid service in this phase without separate approval.

1. [x] Verify a bounded durable wallet job queue, exclusive claims, monotonic fencing, retry/dead letters, opt-out and erasure against real PostgreSQL.
2. [x] Add the staging worker and comparable snapshots, versioned exposure projections and transactional outbox; recheck watch and revision authority at execution/commit for the supported legacy SPL rule.
3. [x] Verify threat revision fanout over old/new scope and existing exposures, including retraction and correction in synthetic staging.
4. [x] Implement provider-wide budgets/coalescing, freshness, authenticated status, explicit paused/degraded UI, and a locally verified daily-generation trigger. Hosted activation and provider/source approvals are separate open gates below.
5. [x] Verify finite browser-closed synthetic 100-wallet staging pilot and worker restart, concurrency, isolated retention/recovery, and document production NO_GO/rollback controls. This does not approve hosting or production.

## First checkpoint

Use PostgreSQL as the candidate queue for a low-frequency staging pilot. A single durable rescan slot is keyed by a cloud watch's unique ID; active claims expose only IDs and lease metadata, never addresses or labels. A new opt-in is a new watch ID and cannot inherit a previous lease. Foreign-key cascade cancels queued work on opt-out/account erasure. Work already claimed has no right to read or commit without further authorization; a later worker must recheck that boundary. Automatic enqueue and delivery are not wired. Candidate discovery/acquisition for provider data, source revisions and cadence remain separate checkpoints.

Run `node scripts/verify-p11-cloud-postgres.mjs --jobs` with Docker and the cached PostgreSQL 16 image. It retains the existing P11 checks and adds an isolated worker role plus P12 tests. The worker role cannot see addresses or labels; the application role cannot inspect the queue. The finish and retry transitions require the same fence and an unexpired lease. Maximum claim size is 20, the initial lease lasts 60 seconds, and the third unsuccessful or expired attempt is terminal. These are staging defaults, not a provider budget or cadence commitment.

Next: bind authorized acquisition to the current watch and lease, make result writes and job acknowledgement atomic, and define a safe repeat-scan generation before enabling any scheduler.

Latest evidence: real PostgreSQL passed with a held row lock on a separate connection, concurrent claims, invalid batch limits, stale completion/retry refusal, reclaimed and exhausted leases, and opt-out/account-erasure cascades. The P11 HTTP and recovery regressions ran in the same command. API typecheck passed; no scheduler or provider was exercised.

## Authorized Solana acquisition

The detached Solana worker runs one lease through the existing wallet evaluator with an injected, bounded reader. Its lease-qualified lookup is owned by a dedicated no-login role and grants workers no direct address/label access. It accepts only the current Solana consent version. Incomplete or unsupported token-program evidence does not replace a comparable snapshot; comparable scope currently requires complete legacy and empty Token-2022 account coverage. This stores only the ordinary delegate projection and both finalized slots, not raw provider payloads.

The successful write acknowledges the current lease and saves the latest snapshot in one statement. The guard checks the same fence, unexpired authorization and non-regressing program slots. The job/snapshot relationship cascades on opt-out; an external read already dispatched is not recalled, but its late result cannot survive removal. The PostgreSQL fixture proves stale/unsupported leases do not dispatch, partial evidence retries, an injected persistence error rolls back acknowledgement, and opt-out during the synthetic read suppresses publication.

## Recurrence and Delegate Evidence Changes

The detached enqueue interface accepts a monotonic generation for a watch. A repeated or older generation does not requeue a finished job, and a newer generation cannot replace work that is queued or leased. A new run resets attempts but preserves the monotonic fence. This is a scheduler input contract, not a running cadence.

For a comparable Solana scan, one PostgreSQL statement acknowledges the job, advances the latest snapshot and conditionally writes a versioned delegate inventory revision and an internal outbox record. Both finalized program slots must not regress; differing evidence for the same finalized legacy slot is refused. Initial evidence establishes a baseline without emitting an event, and a balance-only change just refreshes the latest snapshot. Subsequent inventory changes are not threat assessments, delivery events, or proof that a permission was revoked. Opt-out removes all owned rows by cascade.

The PostgreSQL fixture covers two concurrent schedules of the same generation, rejected active/new and completed/replayed generations, stale and contradictory slots, an injected outbox failure rolling back revision/job state, unchanged and balance-only observations, and opt-out cleanup. Reproduce with the same `--jobs` command. There is no dispatcher and no production database change.

Still open: bounded cadence and source transport, cloud exposure projections/recorrelation and corrective outbox, retention, freshness/status, and the browser-closed staging pilot. The ordinary delegate change outbox is preparation for the later exposure decision, not an implementation of it.

## Indexed Threat Revision Targeting

Snapshot publication also replaces the reverse index of current ordinary delegate edges in the same transaction. A distinct rule-publisher database role records immutable confirmed/retracted delegate-rule scopes and advances the current revision monotonically. It may not read watch edges; the worker may not mutate registry revisions. Duplicate accepted inputs are idempotent, conflicts at the same sequence are rejected, and superseded revisions return no new candidates.

Candidate paging combines the previous scope, new scope and existing projection references on the same cluster. Bounded indexed reads and an ordered UUID cursor deduplicate the union. A candidate is not proof of exposure: an evaluator must recheck current revision and snapshot authority at commit. The source of reviewed revisions and upstream review/provenance remain outside the fixture, which uses synthetic revisions only.

The `--jobs` fixture verifies two synthetic wallets across a scope replacement, one-row pagination, a retraction candidate without any current edge, removal of obsolete reverse edges, and opt-out cancellation.

## Fenced Exposure Projection and Correction

The detached correlator accepts explicit watch, cluster, rule revision and expected snapshot fence. It shares the publisher's per-rule lock, pins the matching latest snapshot row, and refuses stale confirmed observations or incompatible scope. A rule retraction can correct a previously matched attribution without fresh permission evidence. Older or incomplete evidence is never a successful negative. The current predicate is limited to legacy SPL delegate observations from comparable scans.

The transaction writes the latest projection and its immutable version, and, when the backed observation changes, updates the internal outbox. A replacement can yield `corrected`; an explicit retraction can yield `retracted`. Neither means an on-chain permission was revoked. Older pending events for the same finding are superseded when a replacement event is written. Duplicate revision/snapshot pairs do not duplicate versions or events. Removal cascades through private projection and outbox rows.

The local PostgreSQL fixture covers concurrent duplicate evaluation, publication racing an older evaluator, stale snapshot and fence refusal, old/new scope corrections, and rollback if the corrective outbox cannot persist. It does not establish live registry review/freshness, automatic snapshot-triggered recorrelation, notification delivery or production eligibility. A future dispatcher must recheck current rule/watch authority before consuming outbox records.

## Durable Fanout Pages

Publishing a revision seeds its cursor in the same transaction. A worker can commit up to 20 indexed candidates and the cursor position in one transaction; the same rule lock and a skip-locked cursor prevent workers or superseded revisions from racing the page. Candidate work is private and deduplicated by rule revision and watch. Opt-out removes it by cascade. The disposable test injects a cursor-write failure, verifies atomic rollback, handles a held cursor lock, and then resumes with a new worker instance.

## Durable Correlation Execution

Staged correlation work can be claimed in bounded batches with an expiry and a monotonic work fence. Both the projection write and acknowledgement verify the lease; replay after a crash between them is idempotent for the same revision and snapshot. Failed attempts are retried with a delay and stop after three. A stale read does not clear an existing finding; a newer snapshot can reopen the work. The finite consumer is callable from staging code and has no timer or HTTP entry point.

The snapshot transaction also coalesces a private follow-up signal per watch. Draining the inbox atomically enqueues work for matching current rules and existing exposures, even after a revision's page cursor is exhausted. Only the visible matching snapshot fence can be acknowledged. Opt-out removes the inbox and leased work along with private evidence. Synthetic data only; retention for obsolete revision work, live source approval, scheduling and the browser-closed pilot are still open.

The PostgreSQL test covers expired-lease takeover, stale acknowledgement refusal, crash replay, mismatched inbox fence and a newer snapshot re-opening work behind the finished cursor. Run `node scripts/verify-p11-cloud-postgres.mjs --jobs`.

## Shared Provider Admission

The staged Solana profile starts paused. An operator-configured PostgreSQL budget reserves three request units before a scan (cluster identity plus two finalized token account reads), shared across workers and clusters. Failed calls do not refund units. A rate-limit response stores a one-minute cooldown for the shared profile. The worker cannot change the enable flag or unit cap. Denied admission defers the wallet job without consuming an attempt, changing the stored snapshot, or claiming a negative result.

Within one reader instance, simultaneous scans for the same cluster and public wallet share the in-flight acquisition (up to 20 distinct entries). There is no raw-result cache, storage of labels in the provider ledger, or sharing of tenant authorization: each watch separately gates address lookup and publication. Cross-process scans share the budget, not the in-flight promise. Only an explicitly injected transport can be used; the PostgreSQL fixture supplies synthetic responses. This does not approve a live provider, paid credits or cadence.

The local budget test uses `--jobs` and never performs an external request.

## Tenant Monitoring Status

The detached authenticated `GET /cloud/api/monitoring` reads only tenant-bound status metadata via a dedicated no-login function owner. The frontend distinguishes paused, unsupported, pending, stale, degraded, and a recorded comparable scan. Last success and next eligible attempt are separate timestamps; a timestamp or saved watch is not a safety result or a cadence guarantee. A failed status fetch does not break watch management or create a healthy state. Staged pilot mode is explicit, not inferred from provider budget or credentials, and the P11-only composition still returns paused.

The PostgreSQL fixture tests paused/current/stale/degraded and foreign-tenant isolation; the synthetic desktop/mobile browser fixture tests degraded copy and retained last-success time. No production endpoint or schedule is enabled.

## Browser-Independent Pilot

`node scripts/verify-p11-cloud-postgres.mjs --pilot` provisions two synthetic tenants with 50 opted-in wallets each in disposable loopback PostgreSQL. It schedules one explicit generation, kills an owned child process after claiming work but before acquisition, then advances that fixture lease's expiry and launches two fresh child workers with finite batches. A synthetic-only transport refuses unexpected cluster/wallet/method inputs. No browser session or external endpoint is required. The test checks exactly 100 completed jobs, the increased fence on the recovered job, exactly 300 charges, isolated 50-wallet status lists and all 100 snapshot inbox entries drained.

Observed locally: 1,936 ms for the replacement workers plus verification and 2,541 ms maximum initial queue-to-snapshot latency. These numbers include fixture setup/processing as described; they do not predict live provider latency, costs or sustainable cadence. The expiry was simulated after actual process termination. This is one explicitly invoked generation, not a recurring scheduler.

## Offline Monitoring Restore

Run `node scripts/verify-p11-cloud-postgres.mjs --monitor-restore` for the P12 extension of the networkless native backup drill. The synthetic dump contains active wallet leases, snapshots, projection versions, queued work, inbox/outbox records, an unfinished fanout cursor and an enabled budget. Recovery refuses open app or monitoring runtime-role access and other connected clients. In the same guarded transaction as manifest replay, it drops all restored per-watch P12 derived state, closes restored fanout cursors and disables the provider without refunding recorded units. Surviving P11 consent and immutable reviewed revisions are retained. An injected marker failure rolls the monitoring reset back too; a repeated successful replay is safe.

Do not reconnect old workers to a restored database, reuse their credentials, or enable monitoring from the dump. Require a fresh approved registry/consent recheck and explicit fresh orchestration before any rescan. The fixture does not establish a hosted-provider restore or production recovery authority.

## Bounded Runtime Retention

The detached cleanup entry point uses a fixed 30-day staging cutoff and a caller batch from 1 to 100 rows per table. It returns only deletion counts. A separate no-login owner can access only retention metadata and prune candidate tables; the cleanup caller cannot read wallet evidence or invoke a deployment-side scheduler. The batch deletes old internal events, older snapshot/exposure versions no longer referenced by an event, and old terminal or superseded work. It retains current snapshots/projections, the latest snapshot inventory version, active leases, recent events, current fanout cursors, consent, rule history and deletion markers. Stale superseded leases are eligible only after expiry.

The PostgreSQL fixture proves bounds, an invalid batch refusal, repeatability, old versus recent event handling, and current state/active lease preservation. It runs with both `--jobs` and the networkless `--monitor-restore` command. No cleanup is scheduled, and the 30-day window is not a production policy approval.

## Worker and Source Health

The isolated worker records a bounded-run completion tick. The budgeted reader separately records successful verified reads, observed finalized slot progress and the latest failure by cluster. Repeated responses at the same slot do not refresh progress; regressing source slots are refused. A 429 is degraded (not a negative wallet finding). The synthetic pilot view exposes only aggregate health enums, never target addresses, labels, RPC raw data, IDs, budget counters, or diagnostic timestamps shared between tenants. The two-minute threshold is a staging threshold, not an uptime promise.

The PostgreSQL fixture checks paused, no tick, recent tick, old tick, old progress despite repeated successful reads and rate-limit degradation. The fresh headless pilot writes real completion ticks. The offline backup fixture verifies restored health signals are invalidated together with old work. The synthetic browser fixture confirms worker and source states are separately labeled at desktop and mobile widths.

## Daily Staging Cadence and Pause

The selected initial cadence is at most one scan generation per UTC day per explicitly selected, opted-in Solana Devnet watch. The detached tick derives a monotonically increasing UTC generation, serializes through a database control row, and cannot requeue an already accepted generation. New ticks do not take over active work. The cohort schema permits at most 100 watches. Both the cadence and provider start disabled. The synthetic runner requires an active cadence and enrolled watch when claiming, reading the authorized target and publishing. Pausing the fixture disables cadence and new provider admissions together; it keeps existing observations. Already-started network work cannot be recalled, but a publication attempted after pause is refused. Opt-out cascades out of the cohort.

`--pilot` tests two concurrent first-day ticks, an actual terminated worker, a claim interrupted by pause, a rejected post-pause publication, and another 99 successful scans after an emulated next UTC day and opt-out. Both daily generations use explicit test triggers rather than an installed scheduler. Restore leaves both gates disabled and clears restored cohort membership so an operator has to approve it again.

Snapshot publication takes a shared lock on the enabled cadence row through commit. An already-running snapshot commit can finish before a pause commits; a publication queued behind the pause must observe the disabled row and refuse to write. Remote acquisition does not hold the cadence lock. The pilot uses a separate fixture operator role, observes that its uncommitted pause blocks a worker with a valid newer snapshot, commits the pause, and verifies the original snapshot is unchanged. The operator credential is not given to child workers.

## Bounded Staging Entry Point

The unmounted `createStagingMonitorPass` composes the daily tick, fenced Solana reader, persistent definition fanout, snapshot inbox, correlation and worker tick in one awaited local pass. It accepts only trusted dependencies, not request parameters. It checks both pause gates before starting and between stages. It launches at most ten scan batches of five, reads at most five fanout heads with one page per head, drains up to five inbox batches of twenty and consumes up to twenty correlation jobs. It stops starting new stages after the soft monotonic run window; existing work uses the existing RPC and database bounds. The stage runner has no network listener, live transport default, or unawaited continuation.

`--pilot` invokes this entry point inside owned child processes. A paused child returned without RPC requests; active children processed 100 and 99 synthetic wallets over two UTC generations. A synthetic reviewed nonempty delegate scope produced exactly one internal matched event, and a repeated same-day pass used no RPC calls or duplicate events. There was no outbound notification.

## Private State and History Database Read

The detached migration `013-monitoring-history.sql` adds a tenant-bound read through the existing restricted status-reader role. It returns at most 20 current rule projections and 20 historical observations per requested watch, with explicit truncation flags. It exposes no raw snapshot or match payload. A superseding rule, changed snapshot fence or stale snapshot suppresses an otherwise current non-retracted status; prior observations remain readable as history. A retraction is a rule correction, not on-chain revocation. An empty list is not evidence of no exposure. No route is mounted by this migration.

The loopback HTTPS composition mounts the session-bound, no-store `GET /cloud/api/monitoring/watches/:id` only for an explicit synthetic pilot. Unknown, foreign and malformed watch IDs receive the same response. The collapsed-by-default watch panel loads on demand; stale results, historical observations and failed requests stay separate. No client-side persistence or production route was added.

Verification: `--jobs` ran the adapter against PostgreSQL and exercised supersession, stale evidence, retraction and opt-out. The HTTP regression test checked the session, origin, cache policy and foreign/unknown responses. The Chromium fixture checked 1440/390/320 px, on-demand loading and simulated 503 after reopening, with screenshots in `tmp/p11-browser`. API/web typechecks and builds passed; the regular API bundle contains no history handler.

## Measured Load and Release Gates

Retained evidence export in isolated staging: `015-monitoring-export.sql` and the optional per-watch download route provide bounded sections for latest/retained wallet snapshots and retained rule evaluation records, including their stored derived evidence. The recent-session, same-origin and CSRF checks are mandatory. Keyset pagination returns at most five records per download. A missing or foreign watch returns the same response, and opt-out removes the exportable records. Raw provider responses and internal delivery/queue records are excluded. This is not a complete production data-access process; exports across pages can change if retention or new scans run between downloads.

The PostgreSQL suite exercised owner/foreign reads, direct table denial, seven rule evaluation rows across a five/two split, and removal. HTTP tests covered download headers, malformed cursors, foreign session, CSRF and stale authentication. Chromium checked successive downloads at 1440/390/320 px using a synthetic fixture. API and web typechecks passed. No public route or deployed schema was enabled.

Migration `014-provider-dispatch-pacing.sql` separates minute-budget reservation from individual dispatch permits. Paused or cooling-down profiles refuse the next permit, even during a previously reserved scan. With an explicit operator-selected interval, competing workers share a database clock and serialized permit. Optional bounded waits are abortable, do not debit a second scan reservation, and do not count as a negative observation. Already granted/in-flight calls are not recalled. PostgreSQL tests interval serialization, unauthorized configuration writes, and pause after the cluster probe. The synthetic 100-wallet workload remains unpaced; its timing is not a provider benchmark.

The detached Devnet-only transport validates exact HTTPS origin and request shapes, refuses Mainnet and other methods, fixes fetch options to deny redirects and omit ambient credentials, and redacts fetch exceptions. The injected fixture transport is exercised by the headless pilot. This supplies a controlled adapter for future qualification, not a configured or tested live endpoint.

`node --test scripts/p12/provider-check-cli.test.mjs` exercises the actual standalone provider check against a loopback HTTPS fixture. It refuses the untrusted test certificate before any RPC, then observes the known synthetic delegate with all 15 reads after supplying the ephemeral test trust certificate. Standard output and error omit the endpoint, fixture addresses and query credential. This proves the local HTTPS/CLI path, not a live Devnet provider.

User-authorized live Devnet control: the operator finalized a fresh legacy-SPL fixture with Phantom. The P12 CLI verified the positive delegated permission and progressing finalized slots through the official shared Devnet RPC (`fixture_observed`, 5/5 samples, 15 calls; observed p50/p95 in ms: genesis 30/145, legacy finalized 32/38, Token-2022 finalized 30/31). The operator then ran the same check locally through Helius Devnet and reported `fixture_observed`, 5/5 samples, 15 calls (p50/p95: genesis 99/379, legacy finalized 150/152, Token-2022 finalized 141/165 ms). With five samples, p95 is the maximum, not an SLA or load benchmark. Provider dashboard metering and hosted cadence are unverified. No worker or scheduler was activated.

Live countercheck: the operator finalized a Phantom revoke for that exact legacy SPL token account. The public Devnet receipt contained the original account's `revoke` and compute-budget instructions, and the read-only `--revoked` check returned `revocation_observed` in 5/5 samples (15 calls). The same funded token account and mint remained present with no delegate and zero delegated amount; a missing account would not pass. A separately created second control token was not the target of this revoke. The operator subsequently reported the equivalent Helius Devnet result: `revocation_observed`, 5/5 samples, 15 calls (p50/p95: genesis 100/396, legacy finalized 143/152, Token-2022 finalized 140/141 ms). This completes the direct RPC positive and revoke controls, not the full live worker run, provider metering or hosted automation.

One-watch worker integration: `--helius-local-fixture` passed with disposable loopback PostgreSQL and injected responses. The operator then ran `--helius-local` on the authorized control wallet and reported the full live Helius Devnet result: three reads, one saved finalized snapshot, private status `current`, the second active delegate observed, the first revoked delegate absent, tenant isolation intact, duplicate run made no new RPC requests, and opt-out removed the snapshot. The Docker harness reported loopback isolation and no production database use. The test seeded no threat rule (`incidentRuleChecked: false`), so this is not live incident correlation. Neither command installs a scheduler; provider billing reconciliation and hosted cadence are still open.

The separate one-shot invocation accepts only dedicated P12 settings, requires a TLS-verified worker connection string, and checks the database and the current and session roles before starting anything. It logs only UTC generation, elapsed time and fixed aggregate counters, or a generic failure. It has no timer and does not mount in either API bundle. The isolated pilot exercises actual PostgreSQL identity and pause with a dedicated cloned database, plus refusal on the wrong database. This does not verify a hosted TLS endpoint or scheduler.

`node scripts/verify-p11-cloud-postgres.mjs --runner-tls` runs the real one-shot CLI against disposable loopback PostgreSQL with an ephemeral certificate. It refuses an untrusted certificate and a trusted certificate for a different configured host (including an IP literal), accepts the matching host, and verifies zero paused work and redacted output. The runner binds certificate verification to the database URL host explicitly; it does not rely on the driver's SNI choice for an IP address.

One invocation may drain up to three consecutive finite passes with the same pinned UTC generation and a soft 90-second no-new-pass window. It stops when no new scans are queued, no snapshots are stored and no correlation work settles in a pass. Its stop reason is not proof of an empty queue; delayed retries remain durable. The pilot uses a single child with this orchestration for the simulated second UTC day.

The runner also samples the enrolled wallet queue at the end: ready, delayed, live leases, expired leases and dead jobs, plus cadence/provider admission flags and cooldown. This samples only the bounded cohort, returns no identifiers or payloads, and is not a statement about complete correlation or future worker activity.

The 100-wallet pilot rerun completed first-generation drain and verification in 2,234 ms. Database queue-to-snapshot p50/p95/max were 2,606/2,735/2,747 ms, including the simulated lease-expiry rehearsal and local invocation overhead. Budget debit matched transport requests exactly: 300 on day one and 297 on the simulated next UTC day. These are request units, not billable provider credits.

The actual five-row claim under the worker role used a bounded lock step, bitmap heap access and primary-key lookup on `wallet_jobs`: 1.058 ms and 70 shared hits/0 reads in this disposable warm fixture. The diagnostic transaction rolled back and did not lease extra jobs. These are single-run measurements, not production capacity or latency estimates. Reproduce with `--pilot`.

## Local Handoff

Local implementation and regression checks are accepted for the documented legacy SPL scope. Docker reruns passed `--pilot --runner-tls` (100/99 synthetic wallets, interrupted process recovery, cadence fencing, review admission, TLS negative controls, queue and provider bounds) and `--monitor-restore` (networkless native backup/restore, restored work invalidated and provider paused). Focused tests also covered signed-rule rejection and retraction data, tenant export authorization, RPC boundaries, redacted TLS errors and the bounded invocation. These complement the separately recorded one-watch live Helius integration; none represents a hosted production control.

Remaining: an authorized hosted trigger, real source-backed rule, and approved provider/operator/recovery evidence. The [release decision](RELEASE.md) records the external evidence and stop/recovery procedure. Production scheduling and delivery remain off. P12 itself is not marked complete.
