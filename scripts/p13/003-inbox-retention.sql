-- Detached staging cleanup. The caller sees only the number of rows removed.
BEGIN;
CREATE INDEX inbox_item_age ON sigil_cloud.inbox_items(observed_at,watch_id,cluster,threat_id,version);
GRANT SELECT (observed_at,watch_id,cluster,threat_id,version), UPDATE (observed_at), DELETE
  ON sigil_cloud.inbox_items TO sigil_cloud_retention_owner;

CREATE FUNCTION sigil_cloud.prune_private_inbox(batch integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
DECLARE count_removed integer;
BEGIN
  IF batch IS NULL OR batch<1 OR batch>100 THEN
    RAISE EXCEPTION 'invalid inbox retention batch' USING ERRCODE='22023';
  END IF;
  DELETE FROM sigil_cloud.inbox_items WHERE (watch_id,cluster,threat_id,version) IN (
    SELECT watch_id,cluster,threat_id,version FROM sigil_cloud.inbox_items
    WHERE observed_at<statement_timestamp()-interval '30 days'
    ORDER BY observed_at,watch_id,cluster,threat_id,version FOR UPDATE SKIP LOCKED LIMIT batch
  );
  GET DIAGNOSTICS count_removed=ROW_COUNT;
  RETURN count_removed;
END $$;
ALTER FUNCTION sigil_cloud.prune_private_inbox(integer) OWNER TO sigil_cloud_retention_owner;
REVOKE ALL ON FUNCTION sigil_cloud.prune_private_inbox(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.prune_private_inbox(integer) TO sigil_cloud_cleanup;
COMMIT;
