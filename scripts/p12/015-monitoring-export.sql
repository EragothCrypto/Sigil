-- Detached per-watch export of retained derived evidence, not raw RPC or outbox data.
BEGIN;
GRANT SELECT (evidence) ON sigil_cloud.wallet_snapshots TO sigil_cloud_status_reader;
GRANT SELECT (watch_id,fence,generation,legacy_slot,token2022_slot,captured_at,evidence)
  ON sigil_cloud.wallet_snapshot_revisions TO sigil_cloud_status_reader;
GRANT SELECT (snapshot_fence,matches) ON sigil_cloud.delegate_exposure_versions TO sigil_cloud_status_reader;

CREATE FUNCTION sigil_cloud.own_monitoring_export(target uuid, section text, after_cluster text, after_rule text, after_number bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
DECLARE items jsonb;
DECLARE latest jsonb;
DECLARE next_cursor jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sigil_cloud.watches w WHERE w.id=target
    AND w.account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid) THEN RETURN NULL; END IF;

  IF section='snapshots' THEN
    IF after_number IS NULL THEN
      SELECT jsonb_build_object('fence',s.fence::text,'legacySlot',s.legacy_slot::text,'token2022Slot',s.token2022_slot::text,
        'capturedAt',s.captured_at,'evidence',s.evidence) INTO latest
      FROM sigil_cloud.wallet_snapshots s WHERE s.watch_id=target;
    END IF;
    WITH page AS MATERIALIZED (
      SELECT v.fence, jsonb_build_object('fence',v.fence::text,'generation',v.generation::text,'legacySlot',v.legacy_slot::text,
        'token2022Slot',v.token2022_slot::text,'capturedAt',v.captured_at,'evidence',v.evidence) AS item
      FROM sigil_cloud.wallet_snapshot_revisions v
      WHERE v.watch_id=target AND v.fence>coalesce(after_number,0) ORDER BY v.fence LIMIT 6
    ), numbered AS (SELECT *,row_number() OVER (ORDER BY fence) AS n FROM page)
    SELECT coalesce(jsonb_agg(item ORDER BY n) FILTER (WHERE n<=5),'[]'),
      CASE WHEN count(*)>5 THEN jsonb_build_object('fence',(max(fence) FILTER (WHERE n=5))::text) END
      INTO items,next_cursor FROM numbered;
  ELSIF section='correlations' THEN
    WITH page AS MATERIALIZED (
      SELECT v.cluster,v.threat_id,v.version,jsonb_build_object('cluster',v.cluster,'ruleId',v.threat_id,'version',v.version::text,
        'revision',v.revision::text,'status',v.status,'snapshotFence',v.snapshot_fence::text,'evaluatedAt',v.evaluated_at,'matches',v.matches) AS item
      FROM sigil_cloud.delegate_exposure_versions v WHERE v.watch_id=target
        AND (v.cluster,v.threat_id,v.version)>(coalesce(after_cluster,''),coalesce(after_rule,''),coalesce(after_number,0))
      ORDER BY v.cluster,v.threat_id,v.version LIMIT 6
    ), numbered AS (SELECT *,row_number() OVER (ORDER BY cluster,threat_id,version) AS n FROM page)
    SELECT coalesce(jsonb_agg(item ORDER BY n) FILTER (WHERE n<=5),'[]'), CASE WHEN count(*)>5 THEN
      (SELECT jsonb_build_object('cluster',cluster,'ruleId',threat_id,'version',version::text) FROM numbered WHERE n=5) END
      INTO items,next_cursor FROM numbered;
  ELSE RETURN NULL;
  END IF;

  RETURN jsonb_build_object('version','cloud-monitor-export-v1','watchId',target,'section',section,
    'latest',latest,'items',items,'nextCursor',next_cursor);
END;
$$;
ALTER FUNCTION sigil_cloud.own_monitoring_export(uuid,text,text,text,bigint) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.own_monitoring_export(uuid,text,text,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.own_monitoring_export(uuid,text,text,text,bigint) TO sigil_cloud_app;
COMMIT;
