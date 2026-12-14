# P11 Accounts and Explicit Optional Cloud Monitoring

Canonical requirements: [P11 roadmap](../../../docs/sigil-vnext-exposure-monitoring-roadmap.md#p11-accounts-and-explicit-optional-cloud-monitoring). The manual product remains usable without an account. No production deployment, production database change, real account provisioning or provider activation is in scope for local staging.

1. [x] Establish the staging architecture and provider boundary. See the [P11 decision record](ADR.md).
2. [x] Deliver tenant-bound watch/settings persistence and authenticated API, with explicit per-watch opt-in, selective import, opt-out, private export and erasure.
3. [x] Implement staging OIDC login, session lifetime/revocation, CSRF and recent authentication checks. Keep administrator identity separate and enforce MFA through the selected provider policy.
4. [x] Add the gated settings flow. Preserve the original local watchlists and scanner history; no automatic upload or wallet transaction requests.
5. [x] Verify two synthetic accounts, including same public address isolation, unauthenticated and unauthorized access, expiry/logout, repeated consent/removal, export, deletion races and offline backup/re-erasure. No scheduled collection in P11.
6. [x] Record [production eligibility](RELEASE.md) separately. G02/G04/G06 and human cloud/privacy approval remain open.

## Current Checkpoint

The standalone schema candidate in `scripts/p11/001-cloud-watches.sql` adds only private account and watch tables. It is not imported by the live server or any deployment workflow. The synthetic Docker verifier uses a locally available PostgreSQL 16 image, no network, no exposed ports or host volume mounts, and no application credentials. Test command: `node scripts/verify-p11-cloud-postgres.mjs`.

The core watch row has per-account uniqueness and required consent metadata; it does not imply that the account owns the address or that a production worker can collect it. The test binds tenant scope transaction-locally and checks withheld foreign reads, updates and deletes. It also checks denied identity-subject reads, tenant reassignment, consent modification and inserting a duplicate or a row without consent metadata. The synthetic account-delete check proves only that PostgreSQL cascades to owned watches and does not touch the other account. App access, verified consent, authenticated API ownership, session binding, end-to-end erasure and legal approvals must still be verified in their own layers.

The expanded drill passed on the local image ID `sha256:1d5b02d3a9941fbd52437db4107f8c52d6297dac553ca1e5c299ebb3756b4857`. A post-test container query found no P11 containers remaining. No hosted provider, application runtime or production data was used.

## Tenant Watch Store

The detached server module under `artifacts/api-server/src/monitoring/cloud` validates exact bounded watch selections and current affirmative consent. It normalizes chain-native addresses, rejects duplicate or unsupported selections, and accepts the account ID only as a separate server-owned argument. Each operation uses a transaction-local PostgreSQL tenant binding; writes take a per-account transaction lock. Reads use a consistent snapshot, including the watch export. Opt-out in this module deletes the watch; a later affirmative opt-in creates a new ID. No queue or account-erasure operation is wired yet.

`node scripts/verify-p11-cloud-postgres.mjs --store` adds a temporary loopback-only PostgreSQL port with synthetic credentials and runs the compiled store through the restricted role. Tests passed for two accounts sharing a public address, foreign rename/removal as no-op, explicit consent, replay and concurrent idempotence, private export, own removal/re-opt-in, rejected missing-account reads and clearing both pooled clients' tenant context. The standalone networkless SQL drill also passed. Both remove their own container. Baseline: 538 Node tests plus four TypeScript scripts and API typecheck passed.

This checkpoint validated the data layer. The next checkpoint adds the isolated HTTP boundary.

## Session and Private Watch API

The detached router uses an opaque, revocable eight-hour session, an HTTPS host-only cookie, exact origin checks, and a session-bound CSRF value for mutations. Raw session tokens do not go in PostgreSQL. The separate session role can operate on session rows, but cannot read watches or outside identity claims. The existing app role cannot read sessions. Export requires provider authentication within ten minutes of the request.

The router provides session context, watch list/import/rename/removal, scoped watch export, and logout. This does not yet include account deletion or settings. The live route registry does not mount the router. In the test fixture only, two synthetic sessions were issued from server-owned account IDs: no sign-in provider was used and no HTTP test can issue its own session.

`node scripts/verify-p11-cloud-postgres.mjs --store` now also verifies the separate session pool and the actual Express router against PostgreSQL with both synthetic accounts. It covers digest-only storage, expiry/revocation, own-only export, equal treatment of absent/foreign deletion, refusal of foreign rename, and logout leaving the other account's session intact. The HTTP regression additionally checks no-store, unauthenticated requests, incorrect origin and CSRF, exact import shape and stale authentication. The synthetic loopback HTTP check does not exercise browser cookie transport, provider callbacks or production release gates.

Next: verify the staged OIDC boundary and add the authenticated account lifecycle.

## OIDC Login and Callback

The detached login router uses the pinned `openid-client` library. It accepts only a configured HTTPS issuer and callback, validates S256 proof and state/nonce, requires signed RS256 identity claims from the exact issuer/audience and requests fresh authentication. It returns only the verified issuer, subject and authentication time to the identity flow. Access and refresh tokens are not persisted or sent to the browser.

The login attempt uses a separate secure, host-only browser cookie and a five-minute database record. The callback claims and deletes that record atomically before exchanging the authorization code; a replay cannot create another session. The identity role maps the verified issuer and subject to an internal account. It has no access to watch data or session rows. A verified new login rotates an old valid Sigil session in the browser. There is no redirect target supplied by the user and no anonymous provisioning endpoint.

Verification: a local HTTP flow exercised real OIDC library processing against a synthetic signed issuer transport, including rejected origin, missing attempt cookie, replay, nonce, audience, issuer, stale authentication and invalid signature. PostgreSQL separately verified restricted identity-role grants, concurrent idempotent identity mapping, issuer separation, simultaneous callback claims and expiry. Both the networkless and loopback-only migrations passed and the test containers were removed.

This is not a deployed or browser-verified Keycloak login. No Keycloak image is currently cached locally. Still required: compose isolated HTTPS staging and a real provider realm, verify secure-cookie lifecycle and admin MFA/RBAC, and build the opt-in settings flow. Production stays off.

## Account Erasure and Recovery Drill

The staging-only private API now has a self-service erasure handler when a separate erasure connection is injected. It requires the established same-origin session and CSRF controls, recent verified authentication, and the exact confirmation action. The account ID comes only from the session. The erasure role can neither read OIDC subjects nor watches. Account deletion cascades to owned watches and every session. It uses the same per-account transaction lock as watch writes, and the live delete and minimal recovery marker (opaque account ID and erasure time) commit together. If marker creation fails, the account, watches and sessions remain intact. A retry after revocation cannot reuse the logged-out session; a trusted erasure retry is idempotent.

The actual Express/PostgreSQL drill held two synthetic sessions for the account. A forced marker-write failure returned 503 without revoking those sessions. The successful retry raced a watch write and left no account, watch or session behind; the other tenant's session and data remained accessible. The drill then closed HTTP, restored only the captured synthetic rows, and reapplied the separately retained synthetic deletion manifest. It verified no restored account, watches or sessions remained. No provider backup, production data, real account, worker or queued sends were involved.

Still open for release: secure independent storage and retention for recovery markers, a reviewed provider restore/re-erasure runbook, and future queue cancellation before P12 may collect. Sigil data deletion is not deletion of an identity provider account. Neither router is mounted by the live app.

## Private Export and Expiry Cleanup

The staged self-service archive is versioned JSON. A recent session with exact origin and CSRF is required; the server selects the account from that session. The current v2 archive contains the Sigil account ID and creation time, the account's cloud watches (ID, chain, address, label, consent version and timestamp), and the cloud watch display order. Local watchlists, scanner results and other tenants are not included. OIDC identity links, login attempts, session records and recovery markers are not part of this self-service file. Provider and operator-held data requests need their own approved procedure; this is not a claim of full legal data portability. Add any future persisted preferences and user-visible cloud data to the archive and its exact-shape regression.

The staged expiry migration adds a dedicated role for a manually invoked, bounded cleanup batch. It can delete only expired sessions and authorization attempts, and cannot read login secrets or account identifiers or touch watches and recovery markers. A single statement reports counts only and removes at most 500 rows per table, using database time and the stored expiry (eight hours for sessions, five minutes for attempts). No scheduler has been activated.

To exercise the cleanup safely, run `node scripts/verify-p11-cloud-postgres.mjs --store` with Docker and the cached PostgreSQL 16 image. This creates and removes its own synthetic database and uses no production connection. The cleanup batch uses migration 005 and only the cleanup role in a short standalone transaction; log counts only, and use bounded repeats if either count is 500. The full staged schema also includes migrations 006 (preferences) and 007 (watch removals). Retention cadence, backup/log/provider handling and independent recovery-marker storage remain approval gates. Do not apply the batch to a production or legacy analysis database.

## Staging Cloud Settings

The optional `/settings/cloud` UI and local-watchlist link are off unless the staging build explicitly sets `VITE_SIGIL_STAGING_CLOUD=true`. The page expects same-origin `/cloud/api` and `/cloud/auth/login`. The existing production app does not mount those routes and its configuration was not changed. Do not enable this flag on the public build. There is no automatic migration between origins.

The page keeps selection and session proof in memory. A per-selection confirmation is reset when the selection changes; only chosen local EVM watch addresses, labels and chain IDs cross the boundary. A distinct form accepts a manually entered EVM or Solana address after confirmation; backend validation remains authoritative. Cloud rename and removal do not mutate local data. Sensitive actions use existing server reauthentication/CSRF controls. The page distinguishes signed out and unavailable, and does not offer background notifications or execution.

Reproduce the synthetic frontend verification with `node scripts/verify-p11-cloud-browser.mjs` and `node scripts/verify-p11-cloud-browser.mjs --disabled` (local Playwright and Chrome required). The UI harness intercepts requests at the browser boundary and writes screenshots under `tmp/p11-browser/`; it does not establish a live OIDC or database outcome. The real browser/IdP verification is separate below.

## Loopback HTTPS and Keycloak

`node scripts/verify-p11-cloud-postgres.mjs --keycloak` extends the PostgreSQL drill with a temporary local Keycloak realm and a real Chromium login. It needs Docker, cached PostgreSQL 16 and the pinned official Keycloak 26.7.4 image, JDK `keytool`, Playwright, and installed Chrome. Download the [official Keycloak container](https://www.keycloak.org/server/containers) separately with `docker pull quay.io/keycloak/keycloak:26.7.4`; the verifier uses the pinned digest and does not pull at runtime.

The separate staging app binds only to `127.0.0.1` over HTTPS and gives Keycloak the distinct hostname `localhost`, so the Sigil host-only cookie is not shared. One ephemeral test certificate is trusted in the Node verifier process; Chrome allows the local self-signed certificate only in the new fixture contexts, whose network requests are confined to the two loopback origins. Only the Keycloak HTTPS port is published. The verifier generates all credentials and realm files, uses independent database roles, builds the staging UI into its temporary directory, and closes the browser and owned services on exit. It adds no routes to the production app.

This fixture is for staged login, tenant isolation and scoped operator authorization. It does not establish production browser certificate trust, deployed behavior or provider/governance approval.

The real loopback browser drill passed on 2026-11-24. Native form login kept its exact trusted Origin with the staging document's `same-origin` referrer policy; callback and API responses still use `no-referrer`. Both synthetic Keycloak users signed in through signed OIDC, obtained separate secure HttpOnly cookies and stored the same public address with different labels. The first user's export contained only its own watch; deleting that account cleared its cookie, left the second user signed in with its watch intact, and the second user then signed out successfully. The existing PostgreSQL suite in the same run additionally covered expiry, foreign mutation refusal, rollback, concurrent erasure and synthetic re-erasure. This does not verify the separate admin plane.

## Staging Operator MFA and Role Check

The same `--keycloak` drill now verifies a separate Keycloak operator realm and confidential client. The password plus TOTP flow establishes ACR level 2. Sigil checks that exact assurance and the exact status-reader role in the verified ID token; neither tenant session state nor request data supplies the role. An isolated callback attempt is consumed once. No persistent operator session or access to the watch database is granted by the route.

In the real loopback browser, password alone and an invalid OTP did not complete the login. After valid OTP, the scoped reader received only `staging_status` and the disabled monitoring state. An independently authenticated operator-realm user without the role got 403, as did a real tenant session and a replayed callback. The operator could not list tenant watches. The staged role authorizes no tenant or identity management, writes, data listing, or production access.

Still open: approved production issuer, managed provisioning, role-audit/revocation procedures, production deployment, separate provider data lifecycle and release gates. This is not a production IdP recommendation.

## Preferences and Per-Watch Recovery

The watch order preference is bound to the account, uses the existing session/origin/CSRF checks, and accepts only `recent` or `label`. The application role may update only that account column. The preference controls display only, never jobs or notifications. The Keycloak browser test changed it, reloaded, and verified the other user still had its original setting. An isolated PostgreSQL test rejects wrong tenant scope, unknown values, extra input fields and changing an external identity through the update grant. The private archive covers the preference and account erasure removes it.

Watch removal and the minimal recovery marker commit together. Recovery markers contain the opaque watch and account IDs and a system timestamp, not the watched address, label or OIDC identity. The app's role can insert markers under its active account scope but cannot read or edit them. A replayed or foreign removal adds no marker; verified opt-in after removal receives a new ID. No recovery records are exposed by the self-service archive.

The PostgreSQL store drill tested rollback when writing a marker fails, replay, re-opt-in and re-removal of an old synthetic watch with traffic closed. Full PostgreSQL backup verification is separate below. Before reopening a restored environment, account erasures and watch opt-outs must be replayed against matching IDs with evidence of completeness; later opt-ins must not be inferred from the old snapshot.

## Native Backup and Offline Restore

Run `node scripts/verify-p11-cloud-postgres.mjs --restore` with Docker and a cached PostgreSQL 16 image. The drill refuses to combine restore with an exposed database port or browser. It creates one networkless temporary container, makes a native full database `pg_dump` before account erasure and watch opt-out, and restores with `pg_restore` into a separate empty database. The target denies `CONNECT` to normal runtime roles throughout the successful drill. The independently captured synthetic manifest exists in the verifier process, not in the dump. No dump is written to the host.

The drill proved the backup really contained erased data, the opted-out watch and old session/attempt credentials. It rejected a truncated manifest and a target with an app connection grant. An injected late failure rolled back all replay work. Successful replay removed the erased account and opted-out watch, invalidated **all** restored sessions and login attempts, preserved the original marker timestamps, retained the other tenant's watch and setting, and was idempotent. It left the target closed and deleted its temporary container. This does not establish provider backup behavior or the completeness of a real operator's manifest. See the [production hold and evidence needed](RELEASE.md).
