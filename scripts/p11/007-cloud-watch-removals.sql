-- Staging recovery evidence. Do not include addresses, labels, or external identities.
BEGIN;

CREATE TABLE sigil_cloud.watch_removals (
  watch_id uuid NOT NULL,
  account_id uuid NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (watch_id, account_id)
);
ALTER TABLE sigil_cloud.watch_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.watch_removals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON sigil_cloud.watch_removals FROM PUBLIC;
CREATE POLICY record_own_watch_removal ON sigil_cloud.watch_removals FOR INSERT TO sigil_cloud_app
  WITH CHECK (account_id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid);
GRANT INSERT (watch_id, account_id) ON sigil_cloud.watch_removals TO sigil_cloud_app;

COMMIT;
