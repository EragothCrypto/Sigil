# R4: Remote verification handoff

Status: prepared only, not run. Production remains NO_GO. No push, pull request, workflow dispatch, deployment, Vercel access, plan change, or spend is authorized by this handoff.

## Candidate

Use the local tag `rc-2026-12-09-web-r4-local` as the source checkpoint. Resolve it with `git rev-parse rc-2026-12-09-web-r4-local^{commit}` (quote the argument in PowerShell). Do not use a moving branch or substitute a different build. The local Windows build fingerprints and the three disabled frontend flags are recorded in [the R4 matrix](PLAN.md).

## Remote CI, after separate approval

1. Before making the source available remotely, confirm the proposed repo/ref cannot trigger Vercel Git integration, a deployment hook or a deployment workflow. If that cannot be established, stop. The existing `codex/**` push trigger is for GitHub verification, not evidence that Vercel will ignore a push.
2. Verify `.github/workflows/verify.yml` at the candidate SHA and run only the existing **Engineering baseline** workflow in an approved no-deploy context. No production secrets, database URLs, wallets or RPC credentials. Verify the run's source SHA, flags, and all applicable jobs: `verify`, `package`, `retention`, `privacy`, and `advisories`.
3. Expect frozen install, baseline, TypeScript, codegen drift, bundles, built API and report-log regression, package/inventory checks, disposable database checks, and dependency audit to pass. Retain the run URL, SHA, job conclusions and artifact digests. Missing, skipped, timed out or failed checks remain open. Remote artifact hashes are native to that build environment; do not assume Windows and Linux builds are byte-identical.

## Hosting logs, only for an existing authorized target

1. Read-only preflight: identify the existing target, its exact commit and deployment ID, authorized log surfaces, access roles, retention and any existing export/drain. Do not query or export ordinary user logs for this check, enable drains, create a preview, or send a production scan. If no approved isolated environment with this exact candidate exists, record NOT TESTED and stop.
2. In a separately approved isolated target, use one disposable synthetic report and a new test-only ID. Confirm both `/api/sigil/history/:id` and `/api/sigil/history?id=...` return the expected same report. Use a sanitized correlation identifier or a tightly bounded time window; verify the requests reached the access and runtime layers. Never use a real bearer link, copy full URL paths, or put raw log lines in this repo.
3. Inspect the runtime/request layer and the platform access layer separately (and any already enabled downstream sink, if applicable). Pass only if the expected log events are observable and do not contain the synthetic ID in raw or URL-encoded form. A missing event, unavailable layer or mismatched target is inconclusive, not a pass. If a bearer ID is logged, keep NO_GO and record the affected layer and remediation owner without reproducing the value.
4. Record only the candidate SHA, deployment ID, narrow test window, reviewed layer names, counts and pass/fail/unknown. Any additional tooling, hosting spend, configuration changes or deployment require a separate decision.
