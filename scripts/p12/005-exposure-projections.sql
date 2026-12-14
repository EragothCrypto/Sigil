-- Detached staging; no exposed delivery endpoint or tenant read grant.
BEGIN;

ALTER TABLE sigil_cloud.wallet_snapshots ADD COLUMN cluster text CHECK (cluster IN ('devnet','mainnet-beta'));
ALTER TABLE sigil_cloud.delegate_exposure_heads
  ADD COLUMN snapshot_fence bigint CHECK (snapshot_fence > 0),
  ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN status text NOT NULL DEFAULT 'unknown' CHECK (status IN ('matched','not_observed','retracted','unknown')),
  ADD COLUMN matches jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(matches) = 'array' AND octet_length(matches::text) <= 131072);

CREATE TABLE sigil_cloud.delegate_exposure_versions (
  watch_id uuid,
  cluster text,
  threat_id text,
  version bigint CHECK (version > 0),
  revision bigint NOT NULL,
  snapshot_fence bigint NOT NULL CHECK (snapshot_fence > 0),
  status text NOT NULL CHECK (status IN ('matched','not_observed','retracted')),
  matches jsonb NOT NULL CHECK (jsonb_typeof(matches) = 'array' AND octet_length(matches::text) <= 131072),
  evaluated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (watch_id, cluster, threat_id, version),
  UNIQUE (watch_id, cluster, threat_id, revision, snapshot_fence),
  FOREIGN KEY (watch_id, cluster, threat_id) REFERENCES sigil_cloud.delegate_exposure_heads(watch_id, cluster, threat_id) ON DELETE CASCADE,
  FOREIGN KEY (cluster, threat_id, revision) REFERENCES sigil_cloud.delegate_threat_revisions(cluster, threat_id, sequence)
);

CREATE TABLE sigil_cloud.delegate_exposure_outbox (
  watch_id uuid,
  cluster text,
  threat_id text,
  version bigint,
  revision bigint NOT NULL,
  event_kind text NOT NULL CHECK (event_kind IN ('opened','changed','corrected','retracted','no_longer_observed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  superseded_at timestamptz,
  PRIMARY KEY (watch_id, cluster, threat_id, version),
  FOREIGN KEY (watch_id, cluster, threat_id, version)
    REFERENCES sigil_cloud.delegate_exposure_versions(watch_id, cluster, threat_id, version) ON DELETE CASCADE
);
CREATE INDEX delegate_exposure_outbox_pending ON sigil_cloud.delegate_exposure_outbox (watch_id, cluster, threat_id)
  WHERE superseded_at IS NULL;
REVOKE ALL ON sigil_cloud.delegate_exposure_versions, sigil_cloud.delegate_exposure_outbox FROM PUBLIC;
GRANT INSERT, UPDATE (revision, snapshot_fence, version, status, matches) ON sigil_cloud.delegate_exposure_heads TO sigil_cloud_worker;
GRANT SELECT, INSERT ON sigil_cloud.delegate_exposure_versions, sigil_cloud.delegate_exposure_outbox TO sigil_cloud_worker;
GRANT UPDATE (superseded_at) ON sigil_cloud.delegate_exposure_outbox TO sigil_cloud_worker;

COMMIT;
