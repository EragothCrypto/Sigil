-- Detached tenant read; no access to raw snapshot or match evidence.
BEGIN;
GRANT SELECT (fence,legacy_slot,token2022_slot) ON sigil_cloud.wallet_snapshots TO sigil_cloud_status_reader;
GRANT SELECT (watch_id,cluster,threat_id,revision,snapshot_fence,version,status)
  ON sigil_cloud.delegate_exposure_heads TO sigil_cloud_status_reader;
GRANT SELECT (watch_id,cluster,threat_id,revision,version,status,evaluated_at)
  ON sigil_cloud.delegate_exposure_versions TO sigil_cloud_status_reader;
GRANT SELECT (cluster,threat_id,sequence) ON sigil_cloud.delegate_threat_heads TO sigil_cloud_status_reader;

CREATE INDEX delegate_exposure_watch_history ON sigil_cloud.delegate_exposure_versions
  (watch_id,evaluated_at DESC,cluster,threat_id,version DESC);

CREATE FUNCTION sigil_cloud.own_monitoring_history(target uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
  SELECT jsonb_build_object(
    'watchId', w.id,
    'snapshot', CASE WHEN s.watch_id IS NOT NULL THEN jsonb_build_object(
      'capturedAt', s.captured_at, 'legacySlot', s.legacy_slot::text, 'token2022Slot', s.token2022_slot::text,
      'fresh', s.captured_at BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp()) END,
    'current', heads.items, 'currentTruncated', heads.truncated,
    'history', history.items, 'historyTruncated', history.truncated)
  FROM sigil_cloud.watches w
  LEFT JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=w.id
  CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(jsonb_build_object('cluster', q.cluster, 'ruleId', q.threat_id,
      'revision', q.revision::text, 'version', q.version::text,
      'state', CASE WHEN q.is_current THEN 'evaluated' ELSE 'needs_recheck' END,
      'status', CASE WHEN q.is_current THEN q.status END) ORDER BY q.n) FILTER (WHERE q.n<=20), '[]') AS items,
      count(*)>20 AS truncated
    FROM (
      SELECT h.cluster,h.threat_id,h.revision,h.version,h.status,
        (r.sequence=h.revision AND (h.status='retracted' OR (h.status IN ('matched','not_observed')
          AND h.snapshot_fence=s.fence
          AND s.captured_at BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp()))) AS is_current,
        row_number() OVER (ORDER BY h.cluster,h.threat_id) AS n
      FROM sigil_cloud.delegate_exposure_heads h
      LEFT JOIN sigil_cloud.delegate_threat_heads r USING (cluster,threat_id)
      WHERE h.watch_id=w.id
      ORDER BY h.cluster,h.threat_id LIMIT 21
    ) q
  ) heads
  CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(jsonb_build_object('cluster', q.cluster, 'ruleId', q.threat_id,
      'revision', q.revision::text, 'version', q.version::text, 'status', q.status,
      'evaluatedAt', q.evaluated_at) ORDER BY q.n) FILTER (WHERE q.n<=20), '[]') AS items,
      count(*)>20 AS truncated
    FROM (
      SELECT v.cluster,v.threat_id,v.revision,v.version,v.status,v.evaluated_at,
        row_number() OVER (ORDER BY v.evaluated_at DESC,v.cluster,v.threat_id,v.version DESC) AS n
      FROM sigil_cloud.delegate_exposure_versions v
      WHERE v.watch_id=w.id
      ORDER BY v.evaluated_at DESC,v.cluster,v.threat_id,v.version DESC LIMIT 21
    ) q
  ) history
  WHERE w.id=target AND w.account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid;
$$;
ALTER FUNCTION sigil_cloud.own_monitoring_history(uuid) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.own_monitoring_history(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.own_monitoring_history(uuid) TO sigil_cloud_app;
COMMIT;
