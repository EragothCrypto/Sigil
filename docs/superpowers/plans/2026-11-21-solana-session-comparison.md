# Solana Session Comparison Implementation Plan

**Goal:** After two manual Solana scans, show changes in ordinary SPL delegation for one wallet and cluster. Keep the previous comparable report in page memory.

**Architecture:** A pure TypeScript comparator consumes validated reports from the existing Solana endpoint. The React page owns baseline lifetime and the request boundary. The existing report remains the source for current findings and coverage. The comparison uses the legacy program's own finalized slot.

## Comparison Contract

- Accept only live reports returned through `parseSolanaReport`. Both must use the same supported report version, wallet, cluster and finalized commitment, with complete legacy SPL coverage. The second legacy slot must be strictly higher. Any incompatibility yields a reasoned comparison-unavailable state. Token-2022 coverage remains visible separately.
- Match by token-account address and confirm mint identity where a delegate was reported in both snapshots. A conflicting mint makes that comparison unavailable. Report an added or removed recorded delegate, a replacement of one delegate address with another, or a change to the same delegate's recorded allowance. Keep quantities in exact raw units. Changes in balance or the derived spendable bound alone are outside this permission comparison.
- For a missing prior delegate, use wording such as **Delegate no longer observed in the checked scope**. The report contains only delegated accounts, so account closure, ownership change and explicit revocation cannot be distinguished from this evidence.
- A complete first scan establishes a baseline. Advance it after a comparable newer report, including one with zero changes. Preserve it through failures, incomplete legacy reads, same-slot reads and stale/out-of-order responses. Clear it when the wallet or cluster changes, an example is opened, or the page is left. Start fresh after a reload. Use the current-request guard so cancelled or superseded results cannot update comparison state.
- Display the baseline and current finalized legacy slots for comparable reports. Put **What changed?** after the current decision and next action. Use a short status and existing evidence disclosures. A zero-change result describes the two observations and the checked scope. Continue to show the current report's limits.

## Task 1. Comparator

- [x] Add `artifacts/sigil/solana-comparison.test.cjs` following the existing validator test harness. Cover baseline, add, changed raw allowance including a u64 edge, removal, replacement, unchanged, and balance-only changes.
- [x] Cover incomplete and unavailable legacy reads, Token-2022-only partial coverage, mismatched wallet/cluster/version/mint, and equal/out-of-order legacy slots. Verify a non-comparable response preserves the previous baseline.
- [x] Implement the pure comparison in `artifacts/sigil/src/lib/solana-comparison.ts`. Return explicit outcomes and stable account ordering. Run `node --test artifacts/sigil/solana-comparison.test.cjs`.

## Task 2. Page Integration

- [x] Integrate the manual scan in `artifacts/sigil/src/pages/solana-monitor.tsx`, with focused browser coverage for the current report and same-scope failure flows.
- [x] Add `scripts/verify-solana-comparison.mjs` with intercepted API fixtures accepted by the application's report validator. Exercise the first scan, addition, allowance change, scoped removal, incomplete response, HTTP failure, subsequent recovery, examples, input changes, delayed responses and reload.
- [x] Inspect desktop and mobile results, including keyboard access and raw value wrapping. Run the baseline, build and public Mainnet partial and empty controls.

## Scope and Exit Criteria

All state is bounded to one wallet and cluster in the open page. The API, storage, polling, incident attribution, provider configuration, transaction actions and release gates stay outside this slice. P09 remains partially delivered after acceptance. Record the completed cases in planning state before considering browser-local history.

## Acceptance Record

- 2026-11-23: `pnpm test:baseline` passed with 495 Node tests plus four TypeScript scripts. `pnpm build` passed, including typecheck.
- 2026-11-23: `node scripts/verify-solana-comparison.mjs` passed against the built app at 1440 and 390 pixels. The recovery compared slots 102 and 104, skipping the failed and partial attempts. Keyboard-opened evidence showed the exact u64 allowance. Panel captures are `tmp/p09-browser/comparison-fixture-1440.png` and `tmp/p09-browser/comparison-fixture-390.png`.
- 2026-11-21: the actual scanner returned partial coverage for the Mainnet protocol control at slots 472170872-472170874 (27 legacy and two unsupported Token-2022 accounts). The documentation address returned zero accounts for both programs at slot 472170874. Delegate mutations in the browser flow came from fixtures.
- Remaining canonical P09 work includes versioned capped browser-local history, canonical digests, storage lifecycle and quota behavior, and revision-driven exposure transitions. Current-state correlation and reviewed registry revisions are required before threat transitions can be accepted.

## Browser-Local History Follow-Up

The existing comparison now also uses the latest eligible saved snapshot for the same wallet and cluster after opt-in. Saving is initially off and requires an explicit setting change. History applies to complete finalized legacy SPL evidence, including reports whose Token-2022 coverage remains incomplete. Each scope's slots move forward, with no duplicate record for a repeated or older slot. A SHA-256 digest represents the sorted legacy delegate identities and exact allowances, independent of the acquisition slot.

Storage holds at most 20 snapshots across scopes in a versioned entry and excludes evidence older than seven days on use. Expired entries are pruned when the archive is loaded or written. Browser storage failures preserve the in-session result. A file import opens a separate, unverified preview. It cannot write to saved history or establish a baseline. Clear and opt-out remove only Sigil's saved Solana history.

Verification: 500 Node tests plus four TypeScript scripts, workspace build and typecheck passed. Desktop and mobile fixture flows verified opt-in, reload with a later comparison, local export, isolated import, clear, and opt-out after reload. Unit coverage includes ordering, wallet/cluster isolation, caps, expiration, permission digest stability, invalid envelopes, quota failure and separate live/archived report timestamps.

Remaining P09 acceptance requires revision-driven exposure transitions. The existing historical EVM incident catalog does not supply a reviewed current-state Solana predicate. The next integration needs a reviewed, chain-scoped revision and a verified match to a fresh supported permission. Replay new exposure, correction/retraction, stale state, and scoped resolution through deterministic fixtures before wiring any real source.

## Revision Transition Evaluator

`artifacts/sigil/src/lib/solana-exposure-transition.ts` evaluates one reviewed threat revision for one wallet and cluster against a validated Solana report. It binds the policy, revision and legacy finalized slot, requiring fresh complete legacy evidence for a scoped negative. An invalid, stale, incomplete or conflicting read retains the prior observation with unknown current status. The evaluator separates retraction and scope correction from disappearance of a supported chain relationship, and emits no repeated event on exact replay.

The fixture suite replays the F-SOL-03/04 permission sequence and a newly affected persisted grant using the actual report parser, including incomplete legacy coverage between positive and negative reads. It exercises severity changes, retraction, reactivation after a failed rescan, revision rollback, expired revisions, and equal-slot contradictions. These are deterministic fixture checks.

Remaining end-to-end acceptance requires a reviewed registry revision source, a P03/P08 adapter that binds revision/source provenance to a current supported relationship, and display of accepted transitions in the local timeline. The evaluator accepts typed, already-reviewed revisions and has no live callers. The historical Euler catalog and imported archives do not satisfy its input contract. Authority types beyond the ordinary legacy delegate still depend on P07.

## Registry-to-Timeline Integration

The Solana page now evaluates the explicit **Check reviewed registry** action through a bounded same-origin static registry file. Entries require a chain and rule version, exact delegate identity, reviewer, source links and review validity. An accepted revision can re-evaluate the currently displayed fresh finalized report with no new wallet RPC request. Registry requests omit credentials and wallet identifiers. Rollback, omission of an already loaded entry, or conflicting content with the same sequence fail closed for the mounted timeline.

The public asset starts empty. An empty cluster scope is shown as unchecked. Browser fixtures cover the real empty asset, a valid scoped negative, a matching revision against the same scan, a rejected rollback, and a retraction event. Transition history is capped at 20 events for the mounted wallet/cluster view. Unavailable registry reads hide current verdicts while preserving earlier events. The local scan archive stays separate from the live matching path.

Verification: workspace build and 508 Node tests plus four TypeScript scripts passed. The 1440 px and 390 px browser runs exercised registry GET without wallet input, empty/negative/positive results, rollback and retraction. Fixture registry entries remained intercepted test responses.

For live acceptance, review a primary disclosure identifying the exact delegate authority, chain and incident relation, confirm that the predicate represents an ordinary legacy SPL delegation with current read-only RPC evidence, and record source, reviewer, validity and monotonic sequence before changing the public asset. An incident linked only to a protocol administrator, historical signer, or unsupported token authority is insufficient. Then verify a current match, a scoped negative and unavailable behavior through the live path. Broader authority coverage still depends on P07.

## Live Source Qualification

| Primary source reviewed | Qualification for the current predicate |
| --- | --- |
| [Mandiant CLINKSINK analysis](https://cloud.google.com/blog/topics/threat-intelligence/solana-cryptocurrency-stolen-clinksink-drainer-campaigns/) | Documents a Solana phishing campaign and operator/affiliate wallet roles. The disclosed roles do not establish an exact ordinary SPL delegate. |
| [Jupiter Research disclosure](https://discuss.jup.ag/t/demystifying-simulation-spoofing-attacks/22186) | Documents a Solana phishing variant. The disclosure does not establish a currently effective ordinary SPL delegate relationship. |
| [SlowMist wallet-owner incident](https://slowmist.medium.com/beware-of-solana-phishing-attacks-wallet-owner-permissions-may-be-altered-708bbb30518e) | Establishes a wallet-account owner change. The current predicate checks token-account delegation, which is a different authority. |

The public registry stays empty until attribution and a live supported relationship can both be established. The [Solana delegate specification](https://solana.com/docs/tokens/basics/approve-delegate) defines the permission being checked.

`scripts/verify-solana-registry-live.mjs` exercises the running built frontend and actual Solana RPC through the loopback API. With `--allow-empty`, it verifies complete legacy scope, an explicit unchecked empty result, a wallet-independent registry GET, and unavailable behavior under an intercepted HTTP 503. It emitted Mainnet finalized legacy slots 473058798 and 473058808 at desktop and mobile widths, respectively. The selected documentation address had zero legacy accounts at both reads. No incident negative is inferred.

To run full live acceptance, build the frontend and the demo Solana route as described in the [demo checklist](../../colosseum-demo-checklist.md). Set `SIGIL_REGISTRY_THREAT_ID`, `SIGIL_REGISTRY_POSITIVE_WALLET`, and optionally `SIGIL_REGISTRY_CLUSTER` and `SIGIL_REGISTRY_NEGATIVE_WALLET`. Run `node scripts/verify-solana-registry-live.mjs` with Playwright available. The verifier requires a confirmed, unexpired reviewed revision and finalized evidence, including a live matching and currently spendable legacy grant for the positive control. Registry entries and wallet addresses remain operator inputs; the verifier performs read-only lookups.

The [SignLens follow-up](https://signlens.dev/incidents/owner-change-phishing-2025) adds historical delegate approvals to the published November 2025 owner-change case. A read through Sigil's actual scanner of the wallet disclosed by [SlowMist](https://slowmist.medium.com/beware-of-solana-phishing-attacks-wallet-owner-permissions-may-be-altered-708bbb30518e) returned 16 legacy token accounts and zero current delegates at finalized legacy slot 473059631. Overall coverage was partial. This rules out that wallet as the current positive control for the ordinary legacy predicate at that slot. No registry entry was added.

## Delegated Account State Changes

Comparable reports now show a freeze or thaw on an observed ordinary legacy SPL delegate account. The row still describes a delegate replacement or allowance change when those also occur, with a separate account-state explanation and before/after raw allowance and ordinary bound in the evidence. State changes appear in the saved timeline. New digest version 2 includes account state. Archive entries without a digest version remain version 1 and can still be read.

Verification: workspace build and typecheck passed, as did 509 Node tests and four TypeScript scripts. Browser fixtures at 1440 and 390 pixels exercised a freeze without a changed allowance and an initialized-account transition with a changed allowance. This uses state already decoded for delegated accounts. Mint authorities, close authorities and Token-2022 semantics remain outside the currently supported scope.

## Legacy Close Authority Comparison

The current scanner emits an additive, versioned inventory of explicitly recorded close-authority fields for decoded legacy SPL accounts, including accounts without a delegate. Null represents the token-account owner default. The browser validates count, account uniqueness and mint consistency with any delegate observations. The registry evaluator and delegate verdict retain their existing scope.

The comparison uses two snapshots with complete legacy coverage and matches the token account and mint. A missing account or changed mint is unmatched, so the UI makes no removal claim for it. Older snapshots without this evidence can still compare delegate state. New evidence uses digest version 3 and preserves older archive access.

Verification: official codec tests, report-validation and history tests, isolated generated-contract drift, workspace build/typecheck, and 513 Node tests plus four TypeScript scripts passed. Browser fixtures at 1440 and 390 pixels verified older reports, a same-account change to the owner default, and an account absent from the next scan. One actual Mainnet browser read returned 27 legacy accounts and 27 close-authority rows at finalized slot 473061046. The following mobile read and subsequent retry returned unavailable, so there is no completed two-viewport live run for this authority change. Fixture evidence provides the transition check. Mint authorities, Token-2022 and a live reviewed incident match remain open.

## Legacy Mint and Freeze Authority Comparison

For up to 32 distinct observed legacy SPL mints, the scanner requests one finalized mint batch at or after the legacy account slot. It verifies the legacy token program owner, initialized mint layout and authority option tags. Missing or invalid observations are not treated as unset authorities. Mint evidence has independent coverage and does not change the ordinary delegate verdict.

Complete mint evidence for the same wallet and cluster at increasing mint slots can compare recorded mint and freeze authorities for matching mints. Absent mints are unmatched. A partial or unavailable update leaves the last comparable mint baseline intact. New history digest version 4 includes complete mint evidence; prior digest versions remain readable.

Verification: the workspace build, isolated codegen check, 519 Node tests plus four TypeScript scripts, and browser fixtures at 1440 and 390 pixels passed. The fixture compares slots 130 and 132 across a partial read and only reports an unset freeze authority after the complete read. The live Mainnet control `HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ` returned complete coverage for 27 legacy accounts at slot 473062454 and 27 mint observations at slot 473062463. This verifies retrieval, not a live authority transition or incident match.

Remaining acceptance: compare supported Token-2022 authority evidence once P07 provides it, and verify a sourced incident with a current supported grant, scoped negative and unavailable behavior. No reviewed real entry was published.

## Token-2022 Evidence Prerequisite

The internal evidence reader uses the official Token-2022 extension codec, validates program and wallet ownership, and rejects duplicate accounts, wrong account types, malformed options, noncanonical and duplicate TLVs, and unknown layouts. It caps the wallet inventory at 100 accounts, the mint batch at 32 distinct addresses and each decoded account at 4 KiB. The mint read is pinned at or after the finalized account-inventory slot. An invalid or missing mint remains unobserved. Callers must preserve that distinction; a missing record is not a cleared authority.

The reader captures account state and close authority, plus mint/freeze, mint close, permanent delegate, and transfer-hook program/update authority fields. Other recognized extensions are recorded by name only. No transfer, hook execution, allowance, effective-rights, incident or remediation claim is made. Solana's [permanent delegate specification](https://solana.com/docs/tokens/extensions/permanent-delegate) distinguishes this mint-level authority from a revocable account delegate.

The existing Mainnet control `HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ` returned two Token-2022 accounts and both corresponding mint records at finalized slot 473064670 through the read-only RPC adapter and new internal reader. Observed extension types were TransferFeeConfig, MetadataPointer and TokenMetadata, not PermanentDelegate or TransferHook. The latter are exercised only in local codec fixtures. The pinned codec loads and decodes under the repository's Node 24 and Solana Kit versions; dependency installation reported peer-range warnings for sysvars and the package's proof helper. Resolve or explicitly review those warnings before exposing the reader through the report API.

Next: add the versioned report field, defensive client validation, independent comparison and bounded history, and browser fixtures for coverage gaps and real configuration changes. Current endpoint, UI and incident correlation are unchanged.

## Token-2022 Report and Comparison

The report attaches optional `token2022-authority-v1` evidence from a separate finalized mint batch, conserving the existing response verdict and program semantics coverage. Total RPC work is capped at five requests, with legacy and Token-2022 mint batches running independently under the existing shared deadline. The client binds the versioned evidence to its account inventory, slot and extension identities.

The session comparator requires complete configuration evidence at increasing finalized account and mint slots and compares matching account/mint pairs and exact mint identities. A partial or stale report cannot replace its baseline. An unmatched record is not an authority removal. Opt-in digest v5 includes the fields and extension names in canonical order. Earlier archive versions remain readable and do not acquire Token-2022 comparison coverage retrospectively.

Desktop and mobile fixtures replayed a permanent delegate configuration change across a partial read, retaining the baseline and only showing the change once both comparable reads were complete. The integrated Mainnet control used the public wallet above and returned both Token-2022 accounts at finalized slot 473344559 and both mint records at slot 473344560. The scan verdict remained partial. No live change or incident was observed. The bundled scanner, unit tests and workspace build exercise the exact pinned codec path; the install still reports peer warnings in sysvars/proof helpers outside this read-only path. This is not approval to use those helpers or deploy.

Remaining P09 acceptance: qualify primary-source incident attribution to an exact supported relationship and verify a live current match, scoped negative and unavailable handling. The public registry is empty.

## November 2025 Incident Owner Evidence

[SlowMist's first-party investigation](https://slowmist.medium.com/beware-of-solana-phishing-attacks-wallet-owner-permissions-may-be-altered-708bbb30518e) identifies an exact Solana Mainnet account and the program to which its owner field was reassigned. This is distinct from the ordinary legacy SPL delegate predicate: the earlier zero-delegate read does not test the reassignment. The [Solana RPC contract](https://solana.com/docs/rpc/http/getaccountinfo) supports a finalized, zero-byte-slice account metadata lookup.

The scan now adds this explicit owner observation without changing the token-delegate verdict. It uses the same wallet and cluster chosen by the user, requests no account data bytes, rejects executable and malformed records, and returns missing or unavailable without asserting an owner. The optional response field is bound to the scan's wallet. It is not added to newly saved history; future incident evaluations must use fresh evidence. The shared request cap is now six, and the existing deadline and response limits still apply.

| Mainnet control | Integrated scanner result |
| --- | --- |
| Exact incident account published by SlowMist | Observed the exact disclosed program as owner at finalized slot 473345934. |
| Existing public control `HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ` | Observed a different owner at finalized slot 473345934. Its owner is not the System Program; this only qualifies it as a different-owner control, not a safe-wallet test. |
| `vines1vzrYbzLMrdu58ou5XTby4qAqVRLmqo36NKPTg` | Missing on Mainnet at finalized slot 473345935; must not serve as an observed negative or resolution. |

These are evidence acquisition controls, not shipped incident verdicts. A registry rule must bind the exact published account and owner, use monotonic revisions and fresh finalized observations, and distinguish a scoped nonmatch from missing/unavailable evidence. A match establishes the currently recorded owner, not current theft, token rights, program behavior, remaining assets, or remediation success. The existing registry remains empty until the evaluator and browser controls pass.

## P09 Completion Audit

The workspace registry now includes revision 1 of `solana-owner-reassignment-2025-11`, scoped to the exact affected account and recorded owner in SlowMist's Mainnet disclosure. It expires on 2026-12-24 at 12:35 UTC unless reviewed again. The legacy delegate comparison and verdict are unchanged. The report names the exact scope, shows actions and evidence for matches, and distinguishes a scoped nonmatch from missing/stale/unavailable observations. Registry revisions are checked on demand; there is no polling, signing, revocation or cloud persistence.

| Acceptance requirement | Verified evidence |
| --- | --- |
| Bounded validated history and canonical comparable-state digest | History tests verify opt-in snapshots, scope, deterministic digests, idempotence, version compatibility, seven-day retention, 20-entry cap and quota failure. Desktop/mobile fixtures verify reload, export, isolated import preview and clear/disable. |
| Permission and authority diffs only from comparable state | Fixture tests replay exact amount and delegate changes, namespace/slot fences, first baseline, freeze/thaw, close authority, legacy mint/freeze authority and Token-2022 configuration. Partial reads retain prior comparable state and unmatched records are not removals. |
| Revision-driven transitions and failure safety | Fixtures replay the F-SOL-03/04 sequence, persisted permissions affected by a new revision, deduplication, retraction, correction and severity changes. The wallet-owner test verifies same-slot conflicts, stale/missing input, observed resolution and correction on a newer revision. |
| Actual sourced current match and scoped nonmatch | Built local UI with actual Mainnet RPC: 1440 px nonmatch slot 473347040 and match slot 473347042; 390 px nonmatch slot 473347046 and match slot 473347048. Intercepted failures for registry and owner reads verified that current verdicts disappear while earlier events are retained. No wallet permission was changed to obtain these results. |
| Engineering checks | 531 Node tests plus four TypeScript scripts, isolated codegen/typecheck, workspace build and both browser verifiers passed. Known codec peer warnings remain documented for release review. |

To reproduce, build the workspace and bundle the Solana demo route as described in the [demo checklist](../../colosseum-demo-checklist.md). Run `node scripts/verify-solana-registry-live.mjs` with Playwright available, setting `SIGIL_REGISTRY_THREAT_ID=solana-owner-reassignment-2025-11`, `SIGIL_REGISTRY_POSITIVE_WALLET=9w2e3kpt5XUQXLdGb51nRWZoh4JFs6FL7TdEYsvKq6Wb` and `SIGIL_REGISTRY_NEGATIVE_WALLET=HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ`. The bundled registry and fresh RPC state determine the result. Nothing was deployed and P00's public-release decision is unchanged.
