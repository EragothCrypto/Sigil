# P19: Local evidence export

## Accepted scope

Export precisely the currently displayed Solana manual wallet report as versioned JSON, including synthetic examples labeled as such. Validate and read the same artifact in a separate local viewer. Keep original status, coverage, finalized observations, limitations and supported evidence. An imported file is unverified and is never current chain evidence, an audit, or signing clearance. No aggregation with watchlists, history, a second report, or registry state.

Use the existing report validator and preserve parsed report fields only. Bound the file read; reject invalid versions, shape and contradictory reports. Import does not run scans, query registries, persist data or offer wallet actions. No integration with servers, partner credentials, public links, extension, external delivery or billing.

## Verification plan

1. Cover positive, partial/unavailable, synthetic labeling, foreign fields and malformed/archive input in unit tests.
2. Verify actual download and reopen in desktop/mobile Chrome against known fixture responses, including an earlier wallet, fresh browser context, no file-triggered network or history writes, and a rejected artifact.
3. Run baseline, build/typecheck and source-boundary checks. Record completed local scope and update roadmap without promoting any release gate.

## Result

Local acceptance: 2026-12-08. The `sigil-solana-evidence-v1` file contains only a source label and one validated `solana-manual-v1` report. The chosen report's raw quantities, program coverage, exact recorded slots, limitations and supported optional evidence are preserved. No previous comparison, watchlist, history, registry data or session data is read for export. The viewer validates the file shape, version, byte limit (1 MiB) and report consistency. A source label is a file claim, not attested provenance. The viewer is separate from scan results and never performs a request, persists a report or grants action authority.

- Three focused unit tests passed, including out-of-scope fields, archived timestamps, malformed versions, size bounds, forged status and foreign wallet-owner evidence.
- The final built UI passed Chrome at 1440, 390 and 320 px: scan two synthetic wallet scopes, export only the second; open real downloads in a fresh browser context; preserve raw amounts and incomplete coverage; label example separately; reject the inconsistent file; leave browser storage unchanged. No file-action network request, scan or registry lookup was observed. Initial app font requests were blocked; a local favicon read is outside the file-action assertion.
- Build/typecheck and the full baseline passed (616 Node tests plus four TypeScript scripts). No dependencies, production configuration, backend or extension changes in this slice.

## Reproduce

In the local app open `/solana`, select **Review example**, then **Download this report**. Under **Open a saved Solana report**, choose that JSON. Confirm the synthetic label, one recorded delegate, and a raw spendable bound of `250`. Repeat with **Incomplete example**; expected: **Incomplete check** with Token-2022 coverage unsupported, not a negative finding. These examples use no wallet or RPC.

For automated checks with Chrome and Playwright installed:

```powershell
pnpm run build
node scripts/verify-p19-evidence-file.mjs
```

Screenshots are in `tmp/p19-browser/p19-hit-{1440,390,320}.png`. The browser harness serves the built app on loopback with intercepted fixture data; it does not contact a chain provider.

## Deferred

Do not treat this private file format as a public partner contract or a signed receipt. Partner API/SDK, signed feeds and shared links, extension permissions and Solana adapter design, Telegram/webhooks and public deployment remain unimplemented in this slice. Revisit integrations only for a named use case and its release requirements. P20 can proceed locally; existing production gates remain open.
