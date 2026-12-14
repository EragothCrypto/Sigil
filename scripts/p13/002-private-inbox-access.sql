-- Detached staging. The login role has function execution, never table access.
BEGIN;
ALTER TABLE sigil_cloud.inbox_items ADD COLUMN acknowledged_at timestamptz;
CREATE INDEX inbox_watch_order ON sigil_cloud.inbox_items(watch_id,observed_at DESC,cluster,threat_id,version DESC);
GRANT SELECT,INSERT (watch_id),DELETE ON sigil_cloud.inbox_opt_ins TO sigil_cloud_status_reader;
GRANT SELECT,UPDATE (acknowledged_at) ON sigil_cloud.inbox_items TO sigil_cloud_status_reader;
GRANT SELECT (matches) ON sigil_cloud.delegate_exposure_heads TO sigil_cloud_status_reader;

CREATE FUNCTION sigil_cloud.own_inbox_watch(target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM sigil_cloud.watches w WHERE w.id=target AND w.chain='solana:devnet'
    AND w.consent_version='cloud-watch-v1' AND w.account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid);
$$;
ALTER FUNCTION sigil_cloud.own_inbox_watch(uuid) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.own_inbox_watch(uuid) FROM PUBLIC;

CREATE FUNCTION sigil_cloud.read_own_inbox(target uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
  SELECT jsonb_build_object('optedIn', EXISTS(SELECT 1 FROM sigil_cloud.inbox_opt_ins p WHERE p.watch_id=target),
    'items', coalesce(jsonb_agg(jsonb_build_object('cluster',q.cluster,'ruleId',q.threat_id,'version',q.version::text,
      'kind',q.kind,'state',q.state,'observedAt',q.observed_at,'acknowledgedAt',q.acknowledged_at) ORDER BY q.n)
      FILTER (WHERE q.n<=20),'[]'), 'truncated',count(*)>20)
  FROM (SELECT i.cluster,i.threat_id,i.version,i.kind,i.observed_at,i.acknowledged_at,
    row_number() OVER (ORDER BY i.observed_at DESC,i.cluster,i.threat_id,i.version DESC) AS n,
    CASE WHEN i.replaced_at IS NOT NULL OR (r.sequence IS NOT NULL AND v.revision IS NOT NULL AND r.sequence<>v.revision) THEN 'historical'
      WHEN v.version IS NULL OR r.sequence IS DISTINCT FROM v.revision OR h.revision IS DISTINCT FROM v.revision
        OR h.status IS DISTINCT FROM v.status OR h.matches IS DISTINCT FROM v.matches THEN 'needs_recheck'
      WHEN i.kind='rule_retracted' AND h.status='retracted' THEN 'current'
      WHEN h.snapshot_fence=s.fence AND s.captured_at BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp() THEN 'current'
      ELSE 'needs_recheck' END AS state
    FROM sigil_cloud.inbox_items i
    LEFT JOIN sigil_cloud.delegate_exposure_versions v USING (watch_id,cluster,threat_id,version)
    LEFT JOIN sigil_cloud.delegate_exposure_heads h USING (watch_id,cluster,threat_id)
    LEFT JOIN sigil_cloud.delegate_threat_heads r USING (cluster,threat_id)
    LEFT JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=i.watch_id
    WHERE i.watch_id=target ORDER BY i.observed_at DESC,i.cluster,i.threat_id,i.version DESC LIMIT 21) q
  HAVING sigil_cloud.own_inbox_watch(target);
$$;
ALTER FUNCTION sigil_cloud.read_own_inbox(uuid) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.read_own_inbox(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.read_own_inbox(uuid) TO sigil_cloud_app;

CREATE FUNCTION sigil_cloud.set_own_inbox_opt_in(target uuid, enabled boolean)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$ BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,1301));
  IF NOT sigil_cloud.own_inbox_watch(target) OR enabled IS NULL THEN RETURN false; END IF;
  IF enabled THEN INSERT INTO sigil_cloud.inbox_opt_ins(watch_id) VALUES(target) ON CONFLICT DO NOTHING;
  ELSE DELETE FROM sigil_cloud.inbox_opt_ins p WHERE p.watch_id=target; END IF;
  RETURN true;
END $$;
ALTER FUNCTION sigil_cloud.set_own_inbox_opt_in(uuid,boolean) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.set_own_inbox_opt_in(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.set_own_inbox_opt_in(uuid,boolean) TO sigil_cloud_app;

CREATE FUNCTION sigil_cloud.ack_own_inbox(target uuid, target_cluster text, target_rule text, target_version bigint)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$ BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,1301));
  IF NOT sigil_cloud.own_inbox_watch(target) THEN RETURN false; END IF;
  UPDATE sigil_cloud.inbox_items i SET acknowledged_at=coalesce(i.acknowledged_at,clock_timestamp())
  WHERE (i.watch_id,i.cluster,i.threat_id,i.version)=(target,target_cluster,target_rule,target_version);
  RETURN FOUND;
END $$;
ALTER FUNCTION sigil_cloud.ack_own_inbox(uuid,text,text,bigint) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.ack_own_inbox(uuid,text,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.ack_own_inbox(uuid,text,text,bigint) TO sigil_cloud_app;
COMMIT;
