-- Staging-only aggregate observations. No wallet or tenant identifiers.
BEGIN;
CREATE TABLE sigil_cloud.monitor_worker_health (
  profile text PRIMARY KEY CHECK (profile='solana-staging'),
  tick_at timestamptz NOT NULL
);
CREATE TABLE sigil_cloud.monitor_source_health (
  cluster text PRIMARY KEY CHECK (cluster IN ('devnet','mainnet-beta')),
  highest_slot bigint CHECK (highest_slot>=0),
  verified_at timestamptz,
  progressed_at timestamptz,
  failed_at timestamptz
);
REVOKE ALL ON sigil_cloud.monitor_worker_health,sigil_cloud.monitor_source_health FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON sigil_cloud.monitor_worker_health,sigil_cloud.monitor_source_health TO sigil_cloud_worker;
GRANT SELECT ON sigil_cloud.monitor_worker_health,sigil_cloud.monitor_source_health TO sigil_cloud_status_reader;

CREATE FUNCTION sigil_cloud.monitoring_health(pilot boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
  SELECT jsonb_build_object(
    'worker', CASE WHEN NOT pilot OR b.enabled IS NOT TRUE THEN 'paused'
      WHEN h.tick_at IS NULL THEN 'not_seen'
      WHEN h.tick_at NOT BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp() THEN 'stale'
      ELSE 'recent_tick' END,
    'sources', (SELECT jsonb_agg(jsonb_build_object('cluster', scopes.cluster, 'state', CASE
      WHEN NOT pilot OR b.enabled IS NOT TRUE THEN 'paused'
      WHEN b.blocked_until>statement_timestamp() OR (s.failed_at IS NOT NULL AND (s.verified_at IS NULL OR s.failed_at>=s.verified_at)) THEN 'degraded'
      WHEN s.verified_at IS NULL THEN 'not_seen'
      WHEN s.progressed_at IS NULL OR s.verified_at NOT BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp()
        OR s.progressed_at NOT BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp() THEN 'stale'
      ELSE 'recent' END) ORDER BY scopes.cluster)
      FROM (VALUES ('devnet'),('mainnet-beta')) AS scopes(cluster)
      LEFT JOIN sigil_cloud.monitor_source_health s USING (cluster)))
  FROM sigil_cloud.provider_budgets b LEFT JOIN sigil_cloud.monitor_worker_health h USING (profile)
  WHERE b.profile='solana-staging' AND nullif(current_setting('sigil_cloud.account_id',true),'') IS NOT NULL;
$$;
ALTER FUNCTION sigil_cloud.monitoring_health(boolean) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.monitoring_health(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.monitoring_health(boolean) TO sigil_cloud_app;
COMMIT;
