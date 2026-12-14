-- Optional pause-aware per-request pacing for the detached staging runtime.
BEGIN;
ALTER TABLE sigil_cloud.provider_budgets
  ADD COLUMN dispatch_interval_ms integer CHECK (dispatch_interval_ms BETWEEN 100 AND 2000),
  ADD COLUMN next_dispatch_at timestamptz;
GRANT UPDATE (next_dispatch_at) ON sigil_cloud.provider_budgets TO sigil_cloud_worker;
COMMIT;
