-- Staging candidate. The session role is separate from watch storage and identity provisioning.
BEGIN;

CREATE TABLE sigil_cloud.sessions (
  digest text PRIMARY KEY CHECK (digest ~ '^[A-Za-z0-9_-]{43}$'),
  account_id uuid NOT NULL REFERENCES sigil_cloud.accounts (id) ON DELETE CASCADE,
  authenticated_at timestamptz NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (authenticated_at <= issued_at AND expires_at = issued_at + INTERVAL '8 hours')
);
CREATE INDEX cloud_sessions_expiry ON sigil_cloud.sessions (expires_at);
CREATE INDEX cloud_sessions_account ON sigil_cloud.sessions (account_id);

REVOKE ALL ON sigil_cloud.sessions FROM PUBLIC, sigil_cloud_app;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_session;
GRANT SELECT, INSERT, DELETE ON sigil_cloud.sessions TO sigil_cloud_session;

COMMIT;
