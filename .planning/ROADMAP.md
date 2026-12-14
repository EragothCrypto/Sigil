# Sigil vNext Roadmap Index

## Active Priority: Post-Colosseum (2026-11-21)

The [post-Colosseum baseline](../docs/sigil-post-colosseum-baseline.md) reconciles the delivered P00, P01-P06 and P08 slices, records refreshed controls and assigns owners for G01-G12. Use the [24-hour roadmap](../docs/colosseum-24h-roadmap.md) and frozen handoff as historical evidence.

P09 is locally accepted: comparable Solana snapshots, supported authority changes, bounded opt-in history, and the first sourced wallet-owner rule verified with live Mainnet controls. P10 local implementation is complete; the [P10 evidence](phases/p10-monitor-command/PLAN.md#final-workflow-and-accessibility-evidence) separates automated results from deferred manual assistive-technology QA. P11 passed [isolated staging acceptance](phases/p11-private-cloud/PLAN.md), including native backup/restore. Its [production eligibility](phases/p11-private-cloud/RELEASE.md) remains `NO_GO`; P12 can prepare in isolation only, without enabling scheduled collection or delivery.

Canonical [implementation-ready roadmap](../docs/sigil-vnext-exposure-monitoring-roadmap.md) contains 21 phases P00-P20, architecture, current-code inventory, provider decision register, audit gates and all phase acceptance/rollback contracts.

P00 has an implemented engineering baseline and open release gates. P01-P06 and P08 have verified hackathon slices with remaining phase work. The full phase requirements and other delivered slices are mapped in the canonical roadmap and Colosseum handoff.

- MVP-A: P00 applicable baseline/release gates, P01-P06, P08. Local/manual Solana delegate correlation; not always-on.
- MVP-B: P07 as advertised coverage requires, P09-P13 plus cloud/privacy/operations approval. Browser-closed monitoring at approved measured cadence, meaningful alerts.
- Expansion: P14-P19. Selected positions, current EVM rights, noncustodial actions, scoped assistant, future entitlements and integrations.
- P20: measured scale/readiness at each applicable rollout, not deferred basic security.

P15 passed [local staging acceptance](phases/p15-evm-exposure/PLAN.md#final-local-acceptance). The scoped Ethereum exposure adapter and private watch UI are verified; production activation is not approved and the workspace dependency audit remains a release gate.

P18 passed [local acceptance](phases/p18-local-entitlements/PLAN.md#result) for synthetic wallet and Solana Devnet scan limits. Commercial rollout is not approved.

P19 passed [local acceptance](phases/p19-local-evidence-export/PLAN.md#result) for single-report Solana export and offline viewing. Broader integrations remain optional and unapproved.

P20 passed [local acceptance at 1,000 synthetic wallets](phases/p20-measured-hardening/PLAN.md#1000-wallet-local-acceptance). The pilot limit is unchanged. Production release remains a separate decision and is not approved.

P00 evidence remains in the [evidence ledger](../.compliance/VNEXT_P00_BASELINE.md). See [planning state](STATE.md) for the active checkpoint.
