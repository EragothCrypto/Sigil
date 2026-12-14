-- Detached staging candidate; no scheduled or production cleanup.
BEGIN;
ALTER TABLE sigil_cloud.delegate_fanout_cursors ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE INDEX snapshot_history_age ON sigil_cloud.wallet_snapshot_revisions(captured_at,watch_id,fence);
CREATE INDEX exposure_history_age ON sigil_cloud.delegate_exposure_versions(evaluated_at,watch_id,cluster,threat_id,version);
CREATE INDEX exposure_outbox_age ON sigil_cloud.delegate_exposure_outbox(created_at,watch_id,cluster,threat_id,version);
CREATE INDEX retired_correlation_age ON sigil_cloud.delegate_correlation_work(queued_at,cluster,threat_id,sequence,watch_id);
CREATE INDEX retired_fanout_age ON sigil_cloud.delegate_fanout_cursors(created_at,cluster,threat_id,sequence);

GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_retention_owner;
GRANT SELECT (watch_id,fence,created_at), UPDATE (created_at), DELETE ON sigil_cloud.delegate_change_outbox TO sigil_cloud_retention_owner;
GRANT SELECT (watch_id,cluster,threat_id,version,created_at), UPDATE (created_at), DELETE ON sigil_cloud.delegate_exposure_outbox TO sigil_cloud_retention_owner;
GRANT SELECT (watch_id,fence,captured_at), UPDATE (captured_at), DELETE ON sigil_cloud.wallet_snapshot_revisions TO sigil_cloud_retention_owner;
GRANT SELECT (watch_id,cluster,threat_id,version,evaluated_at), UPDATE (evaluated_at), DELETE ON sigil_cloud.delegate_exposure_versions TO sigil_cloud_retention_owner;
GRANT SELECT (watch_id,cluster,threat_id,version) ON sigil_cloud.delegate_exposure_heads TO sigil_cloud_retention_owner;
GRANT SELECT (watch_id,cluster,threat_id,sequence,state,queued_at,due_at,lease_until), UPDATE (due_at), DELETE
  ON sigil_cloud.delegate_correlation_work TO sigil_cloud_retention_owner;
GRANT SELECT (cluster,threat_id,sequence,created_at), UPDATE (created_at), DELETE ON sigil_cloud.delegate_fanout_cursors TO sigil_cloud_retention_owner;
GRANT SELECT (cluster,threat_id,sequence) ON sigil_cloud.delegate_threat_heads TO sigil_cloud_retention_owner;

CREATE FUNCTION sigil_cloud.prune_monitoring(batch integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
DECLARE
  cutoff timestamptz := statement_timestamp() - interval '30 days';
  delegate_events integer; exposure_events integer; snapshot_versions integer;
  exposure_versions integer; work_rows integer; cursor_rows integer;
BEGIN
  IF batch IS NULL OR batch < 1 OR batch > 100 THEN
    RAISE EXCEPTION 'invalid monitoring retention batch' USING ERRCODE='22023';
  END IF;
  DELETE FROM sigil_cloud.delegate_change_outbox WHERE (watch_id,fence) IN (
    SELECT watch_id,fence FROM sigil_cloud.delegate_change_outbox
    WHERE created_at<cutoff ORDER BY created_at,watch_id,fence FOR UPDATE SKIP LOCKED LIMIT batch
  );
  GET DIAGNOSTICS delegate_events = ROW_COUNT;
  DELETE FROM sigil_cloud.delegate_exposure_outbox WHERE (watch_id,cluster,threat_id,version) IN (
    SELECT watch_id,cluster,threat_id,version FROM sigil_cloud.delegate_exposure_outbox
    WHERE created_at<cutoff ORDER BY created_at,watch_id,cluster,threat_id,version FOR UPDATE SKIP LOCKED LIMIT batch
  );
  GET DIAGNOSTICS exposure_events = ROW_COUNT;
  DELETE FROM sigil_cloud.wallet_snapshot_revisions WHERE (watch_id,fence) IN (
    SELECT s.watch_id,s.fence FROM sigil_cloud.wallet_snapshot_revisions s
    WHERE s.captured_at<cutoff
      AND EXISTS (SELECT 1 FROM sigil_cloud.wallet_snapshot_revisions newer WHERE newer.watch_id=s.watch_id AND newer.fence>s.fence)
      AND NOT EXISTS (SELECT 1 FROM sigil_cloud.delegate_change_outbox o WHERE (o.watch_id,o.fence)=(s.watch_id,s.fence))
    ORDER BY s.captured_at,s.watch_id,s.fence FOR UPDATE OF s SKIP LOCKED LIMIT batch
  );
  GET DIAGNOSTICS snapshot_versions = ROW_COUNT;
  DELETE FROM sigil_cloud.delegate_exposure_versions WHERE (watch_id,cluster,threat_id,version) IN (
    SELECT v.watch_id,v.cluster,v.threat_id,v.version FROM sigil_cloud.delegate_exposure_versions v
    JOIN sigil_cloud.delegate_exposure_heads h USING (watch_id,cluster,threat_id)
    WHERE v.evaluated_at<cutoff AND h.version>v.version AND NOT EXISTS (
      SELECT 1 FROM sigil_cloud.delegate_exposure_outbox o
      WHERE (o.watch_id,o.cluster,o.threat_id,o.version)=(v.watch_id,v.cluster,v.threat_id,v.version))
    ORDER BY v.evaluated_at,v.watch_id,v.cluster,v.threat_id,v.version FOR UPDATE OF v SKIP LOCKED LIMIT batch
  );
  GET DIAGNOSTICS exposure_versions = ROW_COUNT;
  DELETE FROM sigil_cloud.delegate_correlation_work WHERE (cluster,threat_id,sequence,watch_id) IN (
    SELECT w.cluster,w.threat_id,w.sequence,w.watch_id FROM sigil_cloud.delegate_correlation_work w
    WHERE w.queued_at<cutoff AND w.due_at<cutoff AND (w.state IN ('done','dead') OR
      ((w.state='pending' OR (w.state='leased' AND w.lease_until<=statement_timestamp())) AND EXISTS (
      SELECT 1 FROM sigil_cloud.delegate_threat_heads h
      WHERE (h.cluster,h.threat_id)=(w.cluster,w.threat_id) AND h.sequence>w.sequence)))
    ORDER BY w.queued_at,w.cluster,w.threat_id,w.sequence,w.watch_id FOR UPDATE OF w SKIP LOCKED LIMIT batch
  );
  GET DIAGNOSTICS work_rows = ROW_COUNT;
  DELETE FROM sigil_cloud.delegate_fanout_cursors WHERE (cluster,threat_id,sequence) IN (
    SELECT c.cluster,c.threat_id,c.sequence FROM sigil_cloud.delegate_fanout_cursors c
    JOIN sigil_cloud.delegate_threat_heads h USING (cluster,threat_id)
    WHERE c.created_at<cutoff AND c.sequence<h.sequence
    ORDER BY c.created_at,c.cluster,c.threat_id,c.sequence FOR UPDATE OF c SKIP LOCKED LIMIT batch
  );
  GET DIAGNOSTICS cursor_rows = ROW_COUNT;
  RETURN jsonb_build_object('delegateEvents',delegate_events,'exposureEvents',exposure_events,
    'snapshotVersions',snapshot_versions,'exposureVersions',exposure_versions,'work',work_rows,'cursors',cursor_rows);
END;
$$;
ALTER FUNCTION sigil_cloud.prune_monitoring(integer) OWNER TO sigil_cloud_retention_owner;
REVOKE ALL ON FUNCTION sigil_cloud.prune_monitoring(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.prune_monitoring(integer) TO sigil_cloud_cleanup;
COMMIT;
