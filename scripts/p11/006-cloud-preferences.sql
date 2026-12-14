-- Staging candidate. Preferences cannot activate collection or notifications.
BEGIN;

ALTER TABLE sigil_cloud.accounts ADD COLUMN watch_order text NOT NULL DEFAULT 'recent'
  CHECK (watch_order IN ('recent', 'label'));

CREATE POLICY own_account_preferences ON sigil_cloud.accounts FOR UPDATE TO sigil_cloud_app
  USING (id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid);
GRANT SELECT (watch_order), UPDATE (watch_order) ON sigil_cloud.accounts TO sigil_cloud_app;

COMMIT;
