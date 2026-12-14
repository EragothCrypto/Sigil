-- Isolated staging read projection. Keep the normal inbox response unchanged.
BEGIN;
GRANT SELECT (id,watch_id,cluster,threat_id,version,phase,attempt,state)
  ON sigil_cloud.delivery_rehearsal_jobs TO sigil_cloud_status_reader;
GRANT SELECT (job_id,attempt,outcome) ON sigil_cloud.delivery_rehearsal_attempts TO sigil_cloud_status_reader;

CREATE FUNCTION sigil_cloud.read_own_inbox_rehearsal(target uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
  SELECT CASE WHEN base.inbox IS NULL THEN NULL ELSE jsonb_set(base.inbox,'{items}',(
    SELECT coalesce(jsonb_agg(
      CASE WHEN failures.items IS NULL THEN item.value
      ELSE item.value || jsonb_build_object('rehearsalFailures',failures.items) END ORDER BY item.position
    ), '[]'::jsonb)
    FROM jsonb_array_elements(base.inbox->'items') WITH ORDINALITY AS item(value, position)
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('phase',j.phase,'reason',a.outcome) ORDER BY j.phase) AS items
      FROM sigil_cloud.delivery_rehearsal_jobs j
      JOIN sigil_cloud.delivery_rehearsal_attempts a ON (a.job_id,a.attempt)=(j.id,j.attempt)
      WHERE j.watch_id=target AND j.cluster=item.value->>'cluster' AND j.threat_id=item.value->>'ruleId'
        AND j.version=(item.value->>'version')::bigint AND j.state='failed'
        AND a.outcome IN ('permanent','unknown','retry_limit','expired')
    ) failures ON true
  )) END
  FROM (SELECT sigil_cloud.read_own_inbox(target) AS inbox) base;
$$;
ALTER FUNCTION sigil_cloud.read_own_inbox_rehearsal(uuid) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.read_own_inbox_rehearsal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.read_own_inbox_rehearsal(uuid) TO sigil_cloud_app;
COMMIT;
