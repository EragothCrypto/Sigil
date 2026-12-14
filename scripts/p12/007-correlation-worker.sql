-- Detached staging. No timer or delivery is enabled by this migration.
BEGIN;
ALTER TABLE sigil_cloud.delegate_correlation_work
  ADD COLUMN requested_fence bigint NOT NULL DEFAULT 0 CHECK (requested_fence >= 0),
  ADD COLUMN work_fence bigint NOT NULL DEFAULT 0 CHECK (work_fence >= 0),
  ADD COLUMN state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','leased','done','dead')),
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN leased_snapshot_fence bigint CHECK (leased_snapshot_fence > 0),
  ADD COLUMN due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD CHECK ((state = 'leased') = (lease_until IS NOT NULL)),
  ADD CHECK ((state = 'leased') = (leased_snapshot_fence IS NOT NULL));
CREATE INDEX delegate_work_due ON sigil_cloud.delegate_correlation_work (due_at,watch_id)
  WHERE state IN ('pending','leased');
GRANT INSERT (requested_fence), UPDATE (requested_fence,work_fence,state,attempts,lease_until,leased_snapshot_fence,due_at)
  ON sigil_cloud.delegate_correlation_work TO sigil_cloud_worker;

CREATE TABLE sigil_cloud.delegate_snapshot_inbox (
  watch_id uuid PRIMARY KEY REFERENCES sigil_cloud.wallet_snapshots(watch_id) ON DELETE CASCADE,
  snapshot_fence bigint NOT NULL CHECK (snapshot_fence > 0),
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX delegate_snapshot_inbox_order ON sigil_cloud.delegate_snapshot_inbox(queued_at,watch_id);
CREATE INDEX delegate_threat_scope_gin ON sigil_cloud.delegate_threat_revisions USING gin(new_scope) WHERE state='confirmed';
REVOKE ALL ON sigil_cloud.delegate_snapshot_inbox FROM PUBLIC;
GRANT SELECT, INSERT (watch_id,snapshot_fence), UPDATE (queued_at,snapshot_fence), DELETE ON sigil_cloud.delegate_snapshot_inbox TO sigil_cloud_worker;
INSERT INTO sigil_cloud.delegate_snapshot_inbox(watch_id,snapshot_fence)
  SELECT watch_id,fence FROM sigil_cloud.wallet_snapshots WHERE cluster IS NOT NULL;
COMMIT;
