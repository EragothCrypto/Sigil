-- Isolated P12 staging candidate. Do not apply to the production scanner database.
BEGIN;

CREATE TABLE sigil_cloud.wallet_jobs (
  watch_id uuid PRIMARY KEY,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'leased', 'done', 'dead')),
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  last_error text CHECK (last_error IN ('provider_unavailable','incomplete_snapshot','worker_failed','lease_expired')),
  CONSTRAINT wallet_job_watch_fk FOREIGN KEY (watch_id) REFERENCES sigil_cloud.watches(id) ON DELETE CASCADE,
  CHECK ((state = 'leased') = (lease_until IS NOT NULL)),
  CHECK (state <> 'queued' OR attempts < 3),
  CHECK (state = 'queued' OR (attempts >= 1 AND fence >= attempts))
);
CREATE INDEX wallet_jobs_due ON sigil_cloud.wallet_jobs (due_at, watch_id) WHERE state = 'queued';
CREATE INDEX wallet_jobs_lease ON sigil_cloud.wallet_jobs (lease_until, watch_id) WHERE state = 'leased';

REVOKE ALL ON sigil_cloud.wallet_jobs FROM PUBLIC;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_worker;
CREATE POLICY worker_watch_identity ON sigil_cloud.watches FOR SELECT TO sigil_cloud_worker USING (true);
GRANT SELECT (id) ON sigil_cloud.watches TO sigil_cloud_worker;
GRANT SELECT, INSERT (watch_id), UPDATE (state, due_at, lease_until, fence, attempts, last_error)
  ON sigil_cloud.wallet_jobs TO sigil_cloud_worker;

COMMIT;
