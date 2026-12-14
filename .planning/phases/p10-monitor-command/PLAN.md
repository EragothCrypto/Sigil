# P10 Monitor Command Experience

Canonical scope: [P10 roadmap](../../../docs/sigil-vnext-exposure-monitoring-roadmap.md#p10-sigil-monitor-v2-command-experience). No background monitoring, accounts, automatic execution, or new release authorization.

## Delivery Sequence

1. [x] Add stable scanner route and keep prior and deep links compatible. Gate the home change with `VITE_SIGIL_MONITOR_HOME=true`; absent or false keeps the scanner at the root.
2. [x] Build an action-first command home from saved watchlist evidence and opt-in Solana snapshots. Distinguish chain, evidence type, observed time and limited/failed/stale/unchecked evidence. Navigate to the original tools for fresh checks.
3. [x] Connect recent reviewed threat-check scope, counts and safe report navigation. Keep exact rule/revision provenance in tab memory, with bounded retention and explicit stale/failed presentation.
4. [x] Finish wallet/threat/history/detail workflow and verify the command home in final desktop/mobile and keyboard/zoom/accessibility scenarios. Flag-off rollback, automated accessibility, keyboard flow and real Chrome zoom passed. Manual assistive-technology QA is deferred, not passed or required from the user for this local implementation.

## First Slice Verification

The flagged and default builds were exercised at 1440, 390 and 320 px. The flagged browser fixture validates empty and mixed local state, prioritized review, skip-link behavior, horizontal fit and prefilled Solana navigation. Opening either home or following its links did not run a scan. Desktop/mobile fixture screenshots are in ignored `tmp/p10-browser`. Workspace build and 533 baseline tests passed. This does not constitute comprehensive G09 or deployed acceptance.

The Solana summary treats a snapshot older than 120 seconds as stale. The 24-hour EVM threshold is a dashboard review policy for saved event observations, not a coverage guarantee. EVM event coverage does not establish current rights. No new persisted data is written by the command home, and historical Solana rows are drawn only from previously opted-in snapshots.

## Incident Handoff Verification

Monitor shows only results produced by the existing explicit Solana registry check, with chain, wallet, rule title and version, counts, observation time, finalized slot and validated source links. Results are not written to storage and are scoped to at most 20 wallet/cluster pairs in the current tab. Rows stop being shown after an hour; current results expire sooner with either the snapshot or the review. Past matches are labeled historical and do not contribute to current counts. A failed registry refresh replaces the previous current verdict with unavailable. Recheck links only prefill the wallet and cluster.

`scripts/verify-monitor-command.mjs` exercises a synthetic incident check, returning to Monitor, opening evidence, expiry without losing the open disclosure, a prefilled recheck without auto-scanning, and controlled registry unavailability at 1440, 390 and 320 px. With `--live-incident`, the same verifier also exercised the real bundled rule and current Mainnet RPC, preserving the observed finalized slot 473350733 from the Solana report in the Monitor. The 536-test baseline (plus four TypeScript checks) and flagged build passed.

## Final Workflow and Accessibility Evidence

- The flagged EVM hygiene view lists scoped approval-event observations with review actions and coverage, without a headline score. Check/refresh and management remain available through the original Approval Events and Watchlist routes. Flag-off restores the legacy hygiene screen and scanner home.
- Saved Solana rows link directly to their wallet and cluster history. A scoped view still allows showing all local snapshots; export and clear remain explicitly archive-wide. Opening history or navigating to a prefilled EVM/Solana investigation did not trigger API calls.
- The final flagged workspace build and 536 baseline tests passed. Desktop/mobile browser runs at 1440, 390 and 320 px covered the empty/mixed home, scope switches, evidence disclosures, explicit check links, and incident expiry/failure. The standalone live check showed the sourced Mainnet case at finalized slot 473352891.
- Axe detected zero violations and zero incomplete checks in the scanned main regions across 13 states, after fixing the inline EVM link's non-color affordance. The verifier used Chrome's actual 200% zoom setting in an isolated profile (DPR 2, 720 CSS px, no horizontal overflow), checked keyboard controls and confirmed named landmarks, heading and links in Chrome's accessibility tree. These checks do not replace a manual assistive-technology walkthrough or close G09.
- Wallet action links expose the row's label and chain as their accessible description; incident source and recheck links expose their rule or wallet scope. Incident rows expose scoped status text to a polite live region. At all three widths the verifier kept keyboard focus on the open disclosure through expiry and found the complete stale status in Chrome's live-region accessibility subtree. Registry unavailability also replaces the current-status text. Baseline 536, web typecheck and the 13-state accessibility verifier passed after these changes.
- Final closeout verified an existing saved-report link and return to `/scan` at all three widths in both flag states, with exactly one read and no re-analysis. Actual Chrome 200% zoom also passed with populated data, a long label, and the exact value 9007199254740991. The final live Mainnet incident matched at finalized slot 473354658. Fresh baseline, generated-contract drift, and workspace build passed.

Reproduce with the feature flag on and `node scripts/verify-monitor-command.mjs --accessibility --live-incident` after building the local preview. The browser verifier needs Playwright and axe-core; point `SIGIL_AXE_PATH` at the local axe script when the repository's temporary copy is absent. For rollback, rebuild with the flag unset and use `--legacy-home`.

### Manual Screen-Reader Walkthrough

The user declined running Narrator tests. Manual assistive-technology verification is deferred to separate QA; this walkthrough is not a request for the user to perform it. No manual screen-reader result is recorded. P00/G09 and public release approval remain open.

Use the local flagged preview with Narrator or NVDA. Record the browser, assistive technology, and actual announcements for these checks:

1. On Monitor, use Tab to find **Skip to content**. Confirm the Monitor heading, **Wallet review**, and **Recent incident checks** are reachable by headings or landmarks, and the selected wallet-review filter is announced.
2. On Solana, use a saved wallet's **View saved snapshots** link to check that the wallet and cluster are announced before snapshot evidence. Confirm **Show all saved snapshots** changes the scope without a scan. Expand **Snapshot evidence** and confirm the digest, slot and link names are readable.
3. Open the public Mainnet case from the P09 acceptance record, run the wallet scan and registry check explicitly, and return to Monitor. Confirm the review outcome, rule scope, match count and evidence details are understandable without color. Leave focus on the expanded **Reviewed rule evidence** disclosure until two minutes after the scan and confirm the wallet-scoped stale transition is announced and focus stays on the disclosure.
4. From Monitor, open **EVM wallet hygiene** and verify a named approval-event link leads to a prefilled manual check, while **Manage and refresh watchlist** leads to the original watchlist workflow.
