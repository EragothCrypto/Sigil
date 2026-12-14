-- Authenticated read projection. The flag is owned by loopback staging, not user input.
BEGIN;
GRANT SELECT (watch_id) ON sigil_cloud.staging_monitor_cohort TO sigil_cloud_status_reader;
CREATE FUNCTION sigil_cloud.own_evm_watch(target uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object(
    'version','cloud-evm-watch-v1','watchId',w.id,
    'state',CASE WHEN c.watch_id IS NULL THEN 'paused' ELSE u.state END,
    'capturedAt',s.captured_at,
    'fresh',coalesce(c.watch_id IS NOT NULL AND b.enabled AND coalesce(b.blocked_until<=statement_timestamp(),true)
      AND j.last_error IS NULL AND s.evidence->>'status'<>'unavailable'
      AND s.captured_at BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp(),false),
    'latest',CASE WHEN s.evidence->>'version'='evm-permissions-v2'
      THEN s.evidence - 'tracking' - 'proxyBaseline' ELSE NULL END)
  FROM sigil_cloud.watches w
  JOIN sigil_cloud.own_unified_monitoring_status(false,true) u ON u.watch_id=w.id
  LEFT JOIN sigil_cloud.staging_monitor_cohort c ON c.watch_id=w.id
  LEFT JOIN sigil_cloud.wallet_jobs j ON j.watch_id=w.id
  LEFT JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=w.id
  LEFT JOIN sigil_cloud.provider_budgets b ON b.profile='evm-staging'
  WHERE w.id=target AND w.account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid
    AND w.chain='eip155:1' AND w.consent_version='cloud-watch-v1';
$$;
ALTER FUNCTION sigil_cloud.own_evm_watch(uuid) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.own_evm_watch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.own_evm_watch(uuid) TO sigil_cloud_app;
COMMIT;
