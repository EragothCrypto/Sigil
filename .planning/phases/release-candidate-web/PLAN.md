# RC-2026-12-09-WEB-R4: Manual web candidate

**Decision: NO_GO. Local evaluation only.** No deployment, push, Store publication, production migration, vendor change or hosting spend. This is a gate preflight against the existing audit, not a new audit or legal opinion.

## Scope and identity

Include manual EVM analysis and manual Solana wallet checks, their existing browser-local tools and evidence-file export, and existing advisory read-only and legal pages. The reviewed Solana incident lookup is an explicit manual check with bounded coverage. Existing API and legacy routes still require regression checks even when they are not the release headline. There is no new browser extension release; an existing marketing or Store link is not evidence that the Store package was evaluated here.

Keep monitoring home, Cloud Settings, hosted workers, external notifications, local permission assistant, transaction creation/signing, partner API and payments out. Build with `VITE_SIGIL_MONITOR_HOME=false`, `VITE_SIGIL_STAGING_CLOUD=false`, `VITE_SIGIL_LOCAL_ASSISTANT=false`. The two existing Vercel configurations retain their maintenance retention cron declaration; no deployment or schedule was tested.

The source checkpoint is the local tag `rc-2026-12-09-web-r4-local`, based on `90410f3951a989946ff5ca2dfb068f9c0a1301da`. It includes the source, tests and planning for the candidate, not unrelated Pitch/video drafts or generated build artifacts. Node 24.22.0. SHA-256 of the tested local outputs:

| Artifact | SHA-256 |
|---|---|
| Web index | `149addbcf23b969b79b075f2d648e4924fa1b6fea50b6eae5fe00d9f4a75e052` |
| Web JS | `a78b8ee4dd3d7c36fe3a92c919ccc6634b9754929fb5560ed0e8fc541fb3c60b` |
| Web CSS | `578a8eaa1603e4ae1203ca4a01e6b39b0a64911433a517654834f21f259986b1` |
| Built API app | `c2ff0e19ed42071bf4af9e307e9217183b90233e055aef330b0e31d9fe22d0c5` |
| Lockfile | `be023dbf3b4747fa6703abea4961ab925d90c2710153093919f8ab30897b7c75` |

## Evidence

| Gate | Local evidence and remaining work | Owner |
|---|---|---|
| G01 Extension | Not in this release scope; leave G01 open for a Store update. Requires the exact installed package, real wallet boundary checks and package provenance. | Engineering + Kevin for Store |
| G02 Analysis access | Built HTTP with disposable PostgreSQL: opaque-link access, legacy-private numeric denial, empty public history and curated access passed. UUID generation on save, target migration and rollback not exercised. Opaque links are bearer links, not authenticated ownership. | Engineering; Kevin for environment |
| G03 Operator | No new evidence of publication or contact/serviceability supplied. | Kevin |
| G04 Vendors | Free bounded RPC controls only. Vendor terms, actual routing, retention and model/provider setup for target not reviewed here. | Kevin + vendor contacts |
| G05 Incident readiness | Runbook and primary/backup access drill still open for target. | Kevin |
| G06 Retention | Unauthorized cron call rejected in built API; earlier isolated retention/restore evidence is not target retention, backups or observed scheduling. | Engineering + Kevin |
| G07 Logs | **Application fix verified locally.** R1 reproduced bearer report IDs in the URL path in logs. R2 logs allowlisted route names, not request paths or query strings. The built log test failed before the fix and passed afterward, including both history wrappers, case/encoded aliases, malformed path handling and a known health route. The rebuilt API served the same synthetic report over both URL forms with actual PostgreSQL; no ID appeared in captured stdout or stderr. Managed access logs, retention and access controls were not tested. | Engineering + Kevin for vendor logs |
| G08 Dependencies and packaging | **Advisory check passes locally.** R1 audit counted 27 findings overall and five in production-dependency mode. R2 frozen install and both dependency audits passed without ignores. No remaining known advisory reported for this lockfile; coverage is limited to the registry and time of the check. R4 source is pinned locally. Remote CI, signed artifact provenance and license/asset checks remain open. | Engineering + Kevin for rights |
| G09 Accessibility | R4 result run: 30 desktop/mobile states, zero detected axe violations. Both clipboard-error entries remain indeterminate in axe; independent rendered contrast and hit-test checks passed on desktop, mobile and true Chrome 200% zoom (13.08:1). Six 200%-zoom states across scanner, Solana and EVM fit the 720 x 450 CSS viewport without horizontal overflow. Prior R3 header/keyboard and scoped EVM/Solana evidence is separate. This does not constitute screen-reader evidence or general accessibility clearance; no extra manual QA was requested or performed. | Engineering |
| G10 Transparency | No new document or legal clearance; verify target wording and product claims with operator/reviewer. | Kevin + reviewer |
| G11 Coverage | R3 web build/typecheck, 616 Node cases and four TypeScript baselines, full fixture-based EVM result suite and narrowed EVM/Solana browser checks passed. R2 API bundle and lockfile are unchanged: isolated codegen, EVM wrapper and Solana failure smokes, Aave/Euler read controls (not paid inference) and built Solana API finalized slots 479535561-479535562 with correctly partial coverage. Candidate on target, broader history/variant/integration sweeps and actual provider/model end-to-end remain pending. | Engineering |
| G12 Paid eligibility | Deferred; no commercial activation in this candidate. | Kevin |

### R2 dependency resolution

The patched resolution set is `vite@7.3.7`, `zod@4.6.6`, `body-parser@2.4.0`, `qs@6.16.1`, `ws@8.23.0`, `undici@7.30.1`, `fast-uri@3.1.9`, `cross-spawn@7.1.1`, and React Router/DOM `7.18.5`. All selected releases passed the existing minimum age; no exception was added. Orval generates native Zod 4 schemas from the unchanged OpenAPI contract. The contract test compares public input/output schema representations rather than Zod internals, and checks runtime optionality. No extension runtime or permissions changed.

### Local reruns

```powershell
pnpm run build
pnpm test:baseline
node scripts/check-codegen.mjs
node scripts/verify-api-build.mjs
node scripts/verify-report-request-logs.mjs
node scripts/verify-solana-api.mjs
node scripts/verify-p19-evidence-file.mjs --narrow-release
node scripts/verify-web-contrast.mjs --results
node scripts/verify-web-contrast.mjs --results --zoom
node scripts/verify-static-headers.mjs
pnpm audit --audit-level=low
pnpm audit --prod --audit-level=low
```

Set the three flags above before building. Browser check needs Chrome and existing Playwright. The API scope smoke refuses unauthenticated retention access and confirms no mounted Cloud Settings or Drift DFX route in the main API. No provider credential or deployment is needed for these reruns.

**R3, 2026-12-10:** The security-header test exposed a Zod 4 dynamic-code capability probe. Set Zod to non-JIT mode before the web app imports its schemas; did not change CSP. The same test now records no unexpected CSP event and still blocks inline/external scripts and external connects. The results suite retains nested evidence, clipboard/share privacy, and read-only success/advisory/unavailable/reset assertions. Its current evidence is in `tmp/p00/web-results-report.json`, bound to the web index hash above.

**R4, 2026-12-14:** Removed opacity from toast descriptions so the copy failure uses the full foreground color of its solid surface. Independent browser measurements sample computed colors into sRGB and verify text bounds and hit-testing after the toast settles. R4 uses Chrome's actual Page zoom setting in a disposable profile; DPR 2, CSS width 720 and visual viewport scale 1 establish real page zoom rather than CSS magnification. Local web build/typecheck and 616 Node cases plus four TypeScript baselines passed. API and lockfile hashes unchanged. Evidence: `tmp/p00/web-results-report.json` and `tmp/p00/result-chrome-zoom-200-clipboard-error.png`.

**Next:** follow the [Remote verification handoff](REMOTE-PREFLIGHT.md) only after separate authorization. The GitHub CI and hosting-log checks are prepared, not run. Keep the existing P00 audit state and NO_GO unchanged.
