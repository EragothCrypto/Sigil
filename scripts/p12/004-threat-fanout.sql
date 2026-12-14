-- Detached staging; only reviewed legacy-SPL delegate scopes are accepted by this path.
BEGIN;

CREATE TABLE sigil_cloud.wallet_delegate_edges (
  watch_id uuid REFERENCES sigil_cloud.wallet_snapshots(watch_id) ON DELETE CASCADE,
  cluster text NOT NULL CHECK (cluster IN ('devnet','mainnet-beta')),
  delegate text CHECK (delegate ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  PRIMARY KEY (watch_id, delegate)
);
CREATE INDEX wallet_delegate_reverse ON sigil_cloud.wallet_delegate_edges (cluster, delegate, watch_id);

CREATE TABLE sigil_cloud.delegate_threat_revisions (
  cluster text CHECK (cluster IN ('devnet','mainnet-beta')),
  threat_id text CHECK (threat_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  sequence bigint CHECK (sequence > 0),
  state text NOT NULL CHECK (state IN ('confirmed','retracted')),
  old_scope text[] NOT NULL CHECK (cardinality(old_scope) <= 100),
  new_scope text[] NOT NULL CHECK (cardinality(new_scope) <= 100 AND ((state = 'retracted') = (cardinality(new_scope) = 0))),
  PRIMARY KEY (cluster, threat_id, sequence)
);
CREATE TABLE sigil_cloud.delegate_threat_heads (
  cluster text,
  threat_id text,
  sequence bigint NOT NULL,
  PRIMARY KEY (cluster, threat_id),
  FOREIGN KEY (cluster, threat_id, sequence) REFERENCES sigil_cloud.delegate_threat_revisions(cluster, threat_id, sequence)
);
CREATE TABLE sigil_cloud.delegate_exposure_heads (
  watch_id uuid REFERENCES sigil_cloud.wallet_snapshots(watch_id) ON DELETE CASCADE,
  cluster text,
  threat_id text,
  revision bigint NOT NULL,
  PRIMARY KEY (watch_id, cluster, threat_id),
  FOREIGN KEY (cluster, threat_id, revision) REFERENCES sigil_cloud.delegate_threat_revisions(cluster, threat_id, sequence)
);
CREATE INDEX delegate_exposure_reverse ON sigil_cloud.delegate_exposure_heads (cluster, threat_id, watch_id);

REVOKE ALL ON sigil_cloud.wallet_delegate_edges, sigil_cloud.delegate_threat_revisions,
  sigil_cloud.delegate_threat_heads, sigil_cloud.delegate_exposure_heads FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON sigil_cloud.wallet_delegate_edges TO sigil_cloud_worker;
GRANT SELECT ON sigil_cloud.delegate_threat_revisions, sigil_cloud.delegate_threat_heads,
  sigil_cloud.delegate_exposure_heads TO sigil_cloud_worker;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_rule_writer;
GRANT SELECT, INSERT ON sigil_cloud.delegate_threat_revisions, sigil_cloud.delegate_threat_heads TO sigil_cloud_rule_writer;
GRANT UPDATE (sequence) ON sigil_cloud.delegate_threat_heads TO sigil_cloud_rule_writer;

COMMIT;
