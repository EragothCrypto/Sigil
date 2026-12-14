-- Detached tenant export; the chronological read view is separate from the stable archive cursor.
BEGIN;
CREATE FUNCTION sigil_cloud.export_own_inbox(target uuid, after_cluster text, after_rule text, after_version bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
  WITH scope AS MATERIALIZED (SELECT target AS watch_id WHERE sigil_cloud.own_inbox_watch(target)), page AS MATERIALIZED (
    SELECT i.cluster,i.threat_id,i.version,i.kind,i.observed_at,i.acknowledged_at,i.replaced_at
    FROM scope JOIN sigil_cloud.inbox_items i USING (watch_id)
    WHERE (i.cluster,i.threat_id,i.version)>(coalesce(after_cluster,''),coalesce(after_rule,''),coalesce(after_version,0))
    ORDER BY i.cluster,i.threat_id,i.version LIMIT 21
  ), numbered AS (SELECT *,row_number() OVER (ORDER BY cluster,threat_id,version) AS n FROM page)
  SELECT jsonb_build_object('version','cloud-inbox-export-v1','watchId',scope.watch_id,'optedInAt',p.opted_in_at,
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('cluster',cluster,'ruleId',threat_id,'version',version::text,
      'kind',kind,'observedAt',observed_at,'acknowledgedAt',acknowledged_at,'replacedAt',replaced_at) ORDER BY n)
      FROM numbered WHERE n<=20),'[]'), 'nextCursor',CASE WHEN (SELECT count(*) FROM page)>20 THEN
      (SELECT jsonb_build_object('cluster',cluster,'ruleId',threat_id,'version',version::text) FROM numbered WHERE n=20) END)
  FROM scope LEFT JOIN sigil_cloud.inbox_opt_ins p USING (watch_id);
$$;
ALTER FUNCTION sigil_cloud.export_own_inbox(uuid,text,text,bigint) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.export_own_inbox(uuid,text,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.export_own_inbox(uuid,text,text,bigint) TO sigil_cloud_app;
COMMIT;
