-- Detached staging only. Publication seeds work but does not start a worker.
BEGIN;

CREATE TABLE sigil_cloud.delegate_fanout_cursors (
  cluster text,
  threat_id text,
  sequence bigint,
  after_watch uuid,
  done boolean NOT NULL DEFAULT false,
  PRIMARY KEY (cluster, threat_id, sequence),
  FOREIGN KEY (cluster, threat_id, sequence) REFERENCES sigil_cloud.delegate_threat_revisions(cluster, threat_id, sequence) ON DELETE CASCADE
);
CREATE INDEX delegate_fanout_pending ON sigil_cloud.delegate_fanout_cursors(cluster, threat_id, sequence) WHERE NOT done;
INSERT INTO sigil_cloud.delegate_fanout_cursors (cluster, threat_id, sequence)
  SELECT cluster, threat_id, sequence FROM sigil_cloud.delegate_threat_heads;

CREATE TABLE sigil_cloud.delegate_correlation_work (
  watch_id uuid REFERENCES sigil_cloud.wallet_snapshots(watch_id) ON DELETE CASCADE,
  cluster text,
  threat_id text,
  sequence bigint,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (cluster, threat_id, sequence, watch_id),
  FOREIGN KEY (cluster, threat_id, sequence) REFERENCES sigil_cloud.delegate_threat_revisions(cluster, threat_id, sequence) ON DELETE CASCADE
);
CREATE INDEX delegate_correlation_watch ON sigil_cloud.delegate_correlation_work(watch_id);
REVOKE ALL ON sigil_cloud.delegate_fanout_cursors, sigil_cloud.delegate_correlation_work FROM PUBLIC;
GRANT SELECT, UPDATE (after_watch, done) ON sigil_cloud.delegate_fanout_cursors TO sigil_cloud_worker;
GRANT INSERT (cluster, threat_id, sequence) ON sigil_cloud.delegate_fanout_cursors TO sigil_cloud_rule_writer;
GRANT SELECT, INSERT (watch_id, cluster, threat_id, sequence) ON sigil_cloud.delegate_correlation_work TO sigil_cloud_worker;

COMMIT;
