-- Staging candidate. The identity role has no access to watches or sessions.
BEGIN;

CREATE TABLE sigil_cloud.oidc_attempts (
  digest text PRIMARY KEY CHECK (digest ~ '^[A-Za-z0-9_-]{43}$'),
  state text NOT NULL CHECK (state ~ '^[A-Za-z0-9_-]{43}$'),
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{43}$'),
  verifier text NOT NULL CHECK (verifier ~ '^[A-Za-z0-9_-]{43}$'),
  expires_at timestamptz NOT NULL
);
CREATE INDEX cloud_oidc_attempts_expiration ON sigil_cloud.oidc_attempts (expires_at);

CREATE POLICY identity_read ON sigil_cloud.accounts FOR SELECT TO sigil_cloud_identity USING (true);
CREATE POLICY identity_create ON sigil_cloud.accounts FOR INSERT TO sigil_cloud_identity WITH CHECK (true);
REVOKE ALL ON sigil_cloud.oidc_attempts FROM PUBLIC, sigil_cloud_app, sigil_cloud_session;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_identity;
GRANT SELECT, INSERT, DELETE ON sigil_cloud.oidc_attempts TO sigil_cloud_identity;
GRANT SELECT (id, oidc_issuer, oidc_subject), INSERT (oidc_issuer, oidc_subject)
  ON sigil_cloud.accounts TO sigil_cloud_identity;

COMMIT;
