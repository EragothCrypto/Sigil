# P18: Local entitlements

## Result

Local acceptance: 2026-12-08. EUR 0, loopback only. No live users, release, provider spend, payments, or changes to the hosted scanner.

| Synthetic profile | Saved wallet entries per account | Minimum between background scan starts per enrolled Solana Devnet watch |
|---|---:|---:|
| Compact | 3 | 48 hours |
| Expanded | 10 | 24 hours |

These are fixtures, not a pricing, tier naming, freshness, or cost decision. An entry is a chain/address pair. The existing hard ceiling and consent requirements remain in place. EVM entries count toward the saved-wallet cap; their scanner does not use this cadence policy. Manual checks, history depth/retention, AI/API and delivery behavior are unchanged. Cadence is a minimum delay, not a guarantee of how often the scheduler runs.

## Enforcement and failure behavior

- The isolated Cloud Settings composition opts in explicitly. The app reads the policy for the session's account only. The client cannot change profiles or supply limits. Repeating an already completed import does not take another slot.
- Real database transactions serialize new imports and scan reservations on the established account advisory lock. Local operators changing a fixture policy must take that same lock before editing it (see the integration fixture). No runtime role can set a tier.
- The dedicated local Solana pass checks policy before remote acquisition. A reservation requires the exact unexpired job fence, an enrolled and consented Devnet watch, and enabled staging gates. A committed reservation counts as a start even if the provider subsequently fails or defers. It is not a billable unit. A stale or racing worker cannot dispatch twice on the same fence. Deferred jobs release the lease without consuming a retry. There is no automatic invocation or external transport in the verifier.
- Downgrades keep all existing entries; at or above the new cap, only new entries are refused. Subsequent scans use the new interval. Missing, invalid, expired or unavailable policy refuses new imports and guarded scan starts; reads, exports, removal and erasure remain independent. Historical matches stay in the normal history (subject to existing retention). Stale evidence still requires a recheck and does not become a current safety claim.
- Opt-out deletes the reservation with the watch, without a new cross-account tracking identifier. Re-import alone neither restores enrollment nor schedules scans. This policy is only for disposable databases; no production backup migration or restore activation is defined. Disable the isolated worker before rollback, keep user evidence unchanged, and do not replace the restricted pass with an unguarded scheduled pass.

## Reproduce

1. Run `node scripts/verify-p11-cloud-postgres.mjs --entitlements-store` with local Docker and the already installed `postgres:16-alpine` image. It uses a temporary database and removes it when finished. No wallet, RPC credentials or external network needed.
2. With the workspace Playwright module and Chrome available, run `node scripts/verify-p11-cloud-browser.mjs --entitlements`. It serves synthetic data only. Screenshots: `tmp/p11-browser/p18-limits-{1440,390,320}.png`.
3. Focused unit tests: `node --test artifacts/api-server/src/monitoring/cloud/entitlements.test.cjs`. Full regression: `pnpm test:baseline`. Build/typecheck: `pnpm run build`.

Acceptance evidence: actual PostgreSQL and HTTP tested last-slot concurrency, idempotency, exact lease fencing, isolation, downgrade, expiry, no dispatch on quota failure, preservation of a prior match through the tenant HTTP history route and quota cleanup on opt-out. The browser test covered missing capability, ready, and unavailable with the prior finding still available. Build/typecheck and 613 Node tests plus the four TypeScript regression scripts passed.

## Decision: no commercial activation

Use local synthetic limits to verify behavior; do not activate charging. Before considering a commercial launch, the operator must approve measured workload/cost and real limits, provider/hosting and billing decisions, data-processing and consumer reviews, accessibility and cancellation flows, and release sign-off including the open workspace dependency-advisory gate. No billing-provider integration was selected: real billing outage, refund, webhook replay, checkout, and paid-provider workflows are unimplemented and not tested. No local acceptance closes G04, G09, G10 or G12.
