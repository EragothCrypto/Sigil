# Sigil Post-Colosseum Baseline

Verified 2026-11-21. Frozen application: `c1a834ec92d9028e384b60c4901fa80313be4574`. The checked-out baseline `90410f3951a989946ff5ca2dfb068f9c0a1301da` differs from that application only in planning and documentation. Historical acceptance and CI evidence remain in the [Colosseum handoff](colosseum-pre-close-handoff.md).

## Reconciled Phases

| Phase | Delivered in the frozen application | Remaining |
| --- | --- | --- |
| P00 | Build and regression baseline, advisory extension boundaries, UUID privacy behavior, SELECT-only schema preflight, and isolated privacy/retention checks | Actual release candidate and installed extension QA, production rollout evidence, and applicable gates below |
| P01 | Solana-specific versioned report with chain, wallet, coverage, finalized slots and bounded outcomes | Shared cross-chain contracts and capability service |
| P02 | Sourced historical EVM attribution and separately labeled Solana examples | Reviewed threat registry, revisions/retractions, and sourced Solana incidents |
| P03 | Deterministic legacy SPL delegate evaluation and bounded outcomes | Shared exposure engine, current incident predicates and policy versioning |
| P04 | Official Solana SDK/codecs and bounded Mainnet/Devnet RPC transport with genesis validation | Production provider qualification and broader decoder coverage as required |
| P05 | Legacy SPL account decoding and enumeration of both token programs | Complete wallet-state model and supported Token-2022 semantics |
| P06 | Per-account delegate, raw balance/allowance, ordinary bound and manual review guidance | Broader rule/action coverage as separately scoped |
| P08 | Manual Solana scan/API/report, safety limits, errors and labeled examples | Incident correlation and local multi-wallet workflow |

## Refreshed Controls

| Control | 2026-11-21 result |
| --- | --- |
| Engineering | `pnpm test:baseline`: 491 Node tests and four TypeScript scripts passed after rerunning with Windows symlink permissions. `pnpm build` passed, including workspace typecheck. Existing web chunk-size and tooltip sourcemap warnings remain. |
| Built API | `node scripts/verify-solana-api.mjs` and `node scripts/verify-api-build.mjs` passed. Invalid input and simulated upstream failure preserve their distinct results, including unavailable coverage with no established count. |
| EVM Aave | Ethereum Mainnet transaction and matching successful receipt for `0x431294ff0238c1b66a8e85bf08210825606cbf3bde284345ed2a02cf950145ac`, block 24145221, selector `0x02c205f0`, seven receipt logs. |
| EVM Euler | Ethereum Mainnet transaction and matching successful receipt for `0xc310a0affe2169d1f6feec1c63dbc7f7c62a887fa48795d327d4d2da2d6b111d`, block 16817996, selector `0x863df8af`, 56 receipt logs. The checked-in catalog supplies historical attribution separately. |
| Solana Mainnet partial | `HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ`, slots 472157152–472157153. Sigil returned `partial`: 27 legacy accounts checked and two Token-2022 accounts unsupported. |
| Solana Mainnet scoped negative | `A1TMhSGzQxMr1TboBKtgixKz1sS6REASMxPo1qsyTSJd`, slot 472157153. Both program queries returned zero accounts and Sigil reported `no_delegates_found` for that scope. |
| Solana Devnet partial | Same documentation address on Devnet, slot 524728358. Sigil returned `partial`: 35 legacy accounts checked and 14 Token-2022 accounts unsupported. |
| Deployed app | Frozen immutable preview returned HTTP 410. The branch preview required Vercel authentication from the unauthenticated probe and its served commit was unverified. A fresh deployed EVM analysis/report round trip and same-candidate browser smoke remain pending. |

EVM verification was a direct public JSON-RPC read of chain ID, transactions and receipts with hash, destination, block and status assertions. Solana verification invoked the actual `scanSolanaWallet` adapter against public RPC endpoints. Receipt log counts describe all logs. Account counts and slots describe the observed snapshots. Repeatable UI inputs and full deployed verifier commands remain in the [handoff](colosseum-pre-close-handoff.md#jury-reproduction).

## Open Release Gates

Working ownership assignment for planning. Kevin is accountable for release decisions and for operator evidence. Sigil engineering owns implementation and verification tasks. External reviewers and vendor contacts are dependencies where indicated, with no appointments assumed. The recorded public-release decision remains `NO_GO`. The [audit state](../.compliance/AUDIT_STATE.md) retains the formal decision and gate history.

| Gate | Responsible owner | Next evidence |
| --- | --- | --- |
| G01 Extension rollout | Sigil engineering; Kevin for Store release | Install exact candidate package in Chrome; exercise wallet result/error and exactly-once behavior; record package and Store rollout decision. |
| G02 Private analysis access | Sigil engineering; Kevin for deployment | Verify UUID creation, legacy numeric denial, curated case access and empty public private-history listing on the release candidate; capture rollout and rollback evidence. |
| G03 Operator/legal facts | Kevin; qualified legal reviewer as needed | Verify published operator facts, serviceability and applicable disclosures. |
| G04 Vendors, AI and transfers | Kevin; vendor contacts for evidence | Record actual vendor terms, routing, retention, transfer and training settings for the intended release. |
| G05 Incident readiness | Kevin | Exercise reporting, access and absence handling; choose backup coverage and obtain applicable legal input. |
| G06 Retention and restores | Sigil engineering; Kevin for operations | Preserve isolated SQL evidence; verify an authorized operational job run and backup/restore inventory with erasure behavior. |
| G07 Logging | Sigil engineering; Kevin for vendor controls | Verify application redaction and vendor log access, retention and deletion settings. |
| G08 Lifecycle, licenses and provenance | Sigil engineering; Kevin for rights evidence | Refresh advisories, shipped component inventory and provenance; resolve asset and license evidence gaps. |
| G09 Accessibility | Sigil engineering | Record keyboard, screen-reader, zoom, contrast and mobile checks for core web and installed extension flows. |
| G10 German transparency | Kevin; qualified reviewer as needed | Verify published product and legal claims; review language and required disclosures for any Germany-directed commercial offer. |
| G11 Analysis quality and coverage | Sigil engineering | Refresh end-to-end Aave/Euler and Solana on a verified candidate, then exercise timeout, invalid/partial data and wider supported surfaces. |
| G12 Paid eligibility | Kevin | Before commercial activation, verify hosting plan eligibility, processor terms and consumer requirements. |

## Execution Order

1. Use this baseline as the active handoff. Keep P00 evidence collection in parallel with private development. Establish an accessible non-production candidate with a known commit for deployed regression checks.
2. Plan a narrow P09 slice for session-local comparison of two scans of the same wallet and cluster. Demonstrate a new delegate, changed allowance, confirmed removal and an incomplete rescan with an unknown result. Keep browser-local history as a separate choice.
3. Extend checked coverage after beta feedback. Resume incident correlation when a sourced incident can be matched to current supported state with positive, scoped-negative and unavailable controls.
