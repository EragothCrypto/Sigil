# P11 Staging Identity and Data Boundary

**Status:** Engineering decision for isolated staging. Production provider, hosting regions, legal terms and activation remain unapproved.

## Decision

Use a standards-based OpenID Connect confidential web client with Authorization Code and PKCE (S256) as the staged identity boundary. Use a local Keycloak realm as the reference staging issuer with synthetic identities; do not build a password database, use a wallet address as authentication, or require identity for the manual scanner. Keycloak is a staging reference, not a selection of production hosting or an instruction to deploy it.

Use an established OIDC client library for token validation and discovery. Pin the trusted issuer and callback at configuration time; require state, nonce and PKCE, single-use callback data, and issuer/audience/time verification. Map only a verified issuer/subject pair to an opaque internal account ID, with no email-address linking. Keep IdP credentials and tokens server-side; store only the claims required for account operation. Use an opaque server-revocable session with a secure, HttpOnly, host-only cookie in the HTTPS staging/production design. Mutations require a session-bound CSRF check and exact trusted origin. Sensitive export/deletion requires recent authentication. Stage admin access separately with MFA and least privilege, never derived from user profile data or watch ownership.

The detached implementation uses pinned `openid-client@6.9.1` and signed ID-token verification. The staged provider adapter currently requires discovery, authorization, token and JWKS endpoints on the configured HTTPS issuer origin, with no redirects followed by the server.

The staging-only operator plane uses a separate realm, confidential client and one-time callback cookie. Its browser login requires a password and TOTP via Keycloak's level-of-authentication flow. Sigil requests essential ACR level 2 and checks that exact value and the explicit `staging-status-reader` role on the signed ID token. It returns only the staging monitoring state: no tenant access, cloud sign-in, provider administration, data mutation, persistent operator session or ability to assign roles. The provider's configuration and role grants are part of the authorization boundary. See [Keycloak step-up authentication](https://www.keycloak.org/docs/latest/server_admin/index.html#_step-up-flow) and the [P11 acceptance plan](PLAN.md).

## Alternatives Considered

- **Homegrown credentials/passkeys:** Rejected for P11. This would add credential recovery, assurance, and abuse-control responsibilities to Sigil.
- **Provider-specific accounts and browser-held tokens:** Deferred. It couples Sigil's data access and logout behavior to a vendor before hosting, contracts, deletion and transfer questions are confirmed.
- **OIDC with isolated staging issuer:** Selected. It supports realistic login/logout/error tests with no real user data or provider spend. Production still requires an approved operator and IdP configuration.

## Authorization and Lifecycle

- Production stays off. Isolated staging uses its own database, cookie origin, issuer and roles. Staging identity, credentials and data never use the existing production analysis database.
- Every private query binds the account ID from the verified server session, never from a request parameter. PostgreSQL row-level security provides a second check through a transaction-scoped account setting under a restricted runtime role; it is not a replacement for application authorization. Account provisioning and erasure are separately privileged, and direct access to external identity claims is not granted to the app role.
- A watch is a request to monitor a public address, not a claim of ownership. Cloud writes start only after affirmative, versioned, per-watch opt-in for user-selected entries. Do not copy local history, labels for unselected watches, or legacy anonymous report IDs automatically.
- Export includes only the requesting account's data. Opt-out/removal must invalidate eligibility and cancel queued work where present before further processing. P12 must recheck authorization immediately before collection or sends; restoring a backup must not silently reactivate deleted or opted-out watches.
- Define retention, deletion deadlines, backup re-erasure and minimal identity-provider records before activation. No automatic account bootstrap from bearer scanner URLs. No jobs, notification sends, signing or wallet custody in this phase.

## Release Prerequisites

Obtain operator approval and applicable G02/G04/G06 evidence for the proposed architecture: account isolation and deploy verification, provider/hosting/contracts/transfers, and practical retention/export/erasure/restore checks. Record the controller's legal basis and DPIA screening or assessment with qualified review. This ADR makes no legal conclusion and does not authorize production DDL or any vendor purchase.

Primary references: [OAuth security best current practice](https://www.rfc-editor.org/info/rfc9700/), [Keycloak OIDC endpoint documentation](https://www.keycloak.org/securing-apps/oidc-layers), [PostgreSQL 16 row security](https://www.postgresql.org/docs/16/ddl-rowsecurity.html).
