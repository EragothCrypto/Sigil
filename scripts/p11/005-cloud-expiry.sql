-- Staging candidate. This grants no authority over accounts, watches, or erasure markers.
BEGIN;

ALTER TABLE sigil_cloud.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.oidc_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.oidc_attempts FORCE ROW LEVEL SECURITY;

CREATE POLICY session_runtime ON sigil_cloud.sessions TO sigil_cloud_session USING (true) WITH CHECK (true);
CREATE POLICY identity_runtime ON sigil_cloud.oidc_attempts TO sigil_cloud_identity USING (true) WITH CHECK (true);

CREATE POLICY expiry_read ON sigil_cloud.sessions FOR SELECT TO sigil_cloud_cleanup USING (expires_at <= CURRENT_TIMESTAMP);
CREATE POLICY expiry_delete ON sigil_cloud.sessions FOR DELETE TO sigil_cloud_cleanup USING (expires_at <= CURRENT_TIMESTAMP);
CREATE POLICY expiry_read ON sigil_cloud.oidc_attempts FOR SELECT TO sigil_cloud_cleanup USING (expires_at <= CURRENT_TIMESTAMP);
CREATE POLICY expiry_delete ON sigil_cloud.oidc_attempts FOR DELETE TO sigil_cloud_cleanup USING (expires_at <= CURRENT_TIMESTAMP);

GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_cleanup;
GRANT SELECT (digest, expires_at), DELETE ON sigil_cloud.sessions, sigil_cloud.oidc_attempts TO sigil_cloud_cleanup;

COMMIT;
