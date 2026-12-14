-- Authenticated staging archive and bounded cleanup. No scheduled execution.
BEGIN;
CREATE INDEX dfx_snapshot_age ON sigil_cloud.dfx_snapshots(captured_at,watch_id,account_slot);

CREATE FUNCTION sigil_cloud.export_own_dfx(target uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH scope AS MATERIALIZED (SELECT target AS watch_id WHERE sigil_cloud.own_dfx_watch(target)),
  retained AS MATERIALIZED (
    SELECT s.* FROM scope JOIN sigil_cloud.dfx_snapshots s USING(watch_id)
    WHERE s.captured_at BETWEEN statement_timestamp()-interval '30 days' AND statement_timestamp()
    ORDER BY s.account_slot DESC LIMIT 5
  )
  SELECT jsonb_build_object('version','cloud-dfx-archive-v1','watchId',scope.watch_id,
    'optedInAt',c.opted_in_at,'includeHistory',coalesce(c.include_history,false),
    'latestFresh',coalesce((SELECT s.captured_at>=statement_timestamp()-interval '2 minutes'
      FROM retained s ORDER BY s.account_slot DESC LIMIT 1),false),
    'items',coalesce((
      SELECT jsonb_agg(jsonb_build_object('version',s.version,'state',s.state,'accountSlot',s.account_slot,
        'anchorSlot',s.anchor_slot,'deploymentReadSlot',s.deployment_read_slot,'deploymentSlot',s.deployment_slot,
        'capturedAt',s.captured_at,'balanceRaw',s.balance_raw::text,'frozenRaw',s.frozen_raw::text,
        'accountCount',s.account_count,'historyCoverage',s.history_coverage,'history',coalesce((
          SELECT jsonb_agg(jsonb_build_object('signature',h.signature,'slot',h.observed_slot,'invocation',h.invocation)
            ORDER BY h.observed_slot DESC,h.signature)
          FROM sigil_cloud.dfx_history_evidence h WHERE (h.watch_id,h.account_slot)=(s.watch_id,s.account_slot)
        ),'[]'::jsonb)) ORDER BY s.account_slot DESC) FROM retained s
    ),'[]'::jsonb))
  FROM scope LEFT JOIN sigil_cloud.dfx_consents c USING(watch_id)
$$;
ALTER FUNCTION sigil_cloud.export_own_dfx(uuid) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.export_own_dfx(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.export_own_dfx(uuid) TO sigil_cloud_app;

GRANT SELECT (captured_at,watch_id,account_slot), UPDATE (captured_at), DELETE
  ON sigil_cloud.dfx_snapshots TO sigil_cloud_retention_owner;
CREATE FUNCTION sigil_cloud.prune_dfx_snapshots(batch integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE removed integer;
BEGIN
  IF batch IS NULL OR batch<1 OR batch>100 THEN
    RAISE EXCEPTION 'invalid dfx retention batch' USING ERRCODE='22023';
  END IF;
  DELETE FROM sigil_cloud.dfx_snapshots s WHERE (s.watch_id,s.account_slot) IN (
    SELECT c.watch_id,c.account_slot FROM sigil_cloud.dfx_snapshots c
    WHERE c.captured_at<statement_timestamp()-interval '30 days'
    ORDER BY c.captured_at,c.watch_id,c.account_slot FOR UPDATE SKIP LOCKED LIMIT batch
  );
  GET DIAGNOSTICS removed=ROW_COUNT;
  RETURN removed;
END $$;
ALTER FUNCTION sigil_cloud.prune_dfx_snapshots(integer) OWNER TO sigil_cloud_retention_owner;
REVOKE ALL ON FUNCTION sigil_cloud.prune_dfx_snapshots(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.prune_dfx_snapshots(integer) TO sigil_cloud_cleanup;
COMMIT;
