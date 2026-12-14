-- Detached staging profile. Nothing may use it until an operator explicitly enables it.
BEGIN;
CREATE TABLE sigil_cloud.provider_budgets (
  profile text PRIMARY KEY CHECK (profile = 'solana-staging'),
  enabled boolean NOT NULL DEFAULT false,
  unit_cap integer NOT NULL DEFAULT 60 CHECK (unit_cap BETWEEN 3 AND 300),
  units integer NOT NULL DEFAULT 0 CHECK (units BETWEEN 0 AND 300),
  window_start timestamptz NOT NULL DEFAULT clock_timestamp(),
  blocked_until timestamptz
);
INSERT INTO sigil_cloud.provider_budgets(profile) VALUES ('solana-staging');
REVOKE ALL ON sigil_cloud.provider_budgets FROM PUBLIC;
GRANT SELECT, UPDATE (units,window_start,blocked_until) ON sigil_cloud.provider_budgets TO sigil_cloud_worker;
ALTER TABLE sigil_cloud.wallet_jobs DROP CONSTRAINT wallet_jobs_last_error_check;
ALTER TABLE sigil_cloud.wallet_jobs ADD CHECK (last_error IN
  ('provider_unavailable','incomplete_snapshot','worker_failed','lease_expired','provider_deferred'));
COMMIT;
