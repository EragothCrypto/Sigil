-- Staging candidate. Not part of an automatic deploy or a legacy-database migration.
BEGIN;

CREATE SCHEMA sigil_cloud;
REVOKE ALL ON SCHEMA sigil_cloud FROM PUBLIC;

CREATE TABLE sigil_cloud.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  oidc_issuer text NOT NULL CHECK (length(oidc_issuer) BETWEEN 1 AND 512),
  oidc_subject text NOT NULL CHECK (length(oidc_subject) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (oidc_issuer, oidc_subject)
);

CREATE TABLE sigil_cloud.watches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES sigil_cloud.accounts (id) ON DELETE CASCADE,
  chain text NOT NULL,
  address text NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  consent_version text NOT NULL CHECK (consent_version ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  consented_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, chain, address),
  CHECK (
    (chain IN ('eip155:1', 'eip155:10', 'eip155:56', 'eip155:137', 'eip155:8453', 'eip155:42161', 'eip155:11155111')
      AND address ~ '^0x[0-9a-f]{40}$')
    OR (chain IN ('solana:mainnet-beta', 'solana:devnet') AND address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$')
  )
);

ALTER TABLE sigil_cloud.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.watches ENABLE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.watches FORCE ROW LEVEL SECURITY;

CREATE POLICY own_account ON sigil_cloud.accounts FOR SELECT TO sigil_cloud_app
  USING (id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid);
CREATE POLICY own_watch ON sigil_cloud.watches FOR ALL TO sigil_cloud_app
  USING (account_id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid)
  WITH CHECK (account_id = NULLIF(current_setting('sigil_cloud.account_id', true), '')::uuid);

REVOKE ALL ON ALL TABLES IN SCHEMA sigil_cloud FROM PUBLIC;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_app;
GRANT SELECT (id, created_at) ON sigil_cloud.accounts TO sigil_cloud_app;
GRANT SELECT, DELETE ON sigil_cloud.watches TO sigil_cloud_app;
GRANT INSERT (id, account_id, chain, address, label, consent_version), UPDATE (label)
  ON sigil_cloud.watches TO sigil_cloud_app;

COMMIT;
