-- Staging candidate. Recovery evidence has no watch addresses or identity claims.
BEGIN;

CREATE TABLE sigil_cloud.account_erasures (
  account_id uuid PRIMARY KEY,
  erased_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE sigil_cloud.account_erasures ENABLE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.account_erasures FORCE ROW LEVEL SECURITY;

CREATE POLICY erase_own_account_lookup ON sigil_cloud.accounts FOR SELECT TO sigil_cloud_erase
  USING (id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid);
CREATE POLICY erase_own_account ON sigil_cloud.accounts FOR DELETE TO sigil_cloud_erase
  USING (id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid);
CREATE POLICY record_own_erasure ON sigil_cloud.account_erasures FOR INSERT TO sigil_cloud_erase
  WITH CHECK (account_id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid);

REVOKE ALL ON sigil_cloud.account_erasures FROM PUBLIC, sigil_cloud_app, sigil_cloud_session, sigil_cloud_identity;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_erase;
GRANT SELECT (id), DELETE ON sigil_cloud.accounts TO sigil_cloud_erase;
GRANT INSERT (account_id) ON sigil_cloud.account_erasures TO sigil_cloud_erase;

COMMIT;
