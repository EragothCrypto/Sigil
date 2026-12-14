-- Detached staging tenant view; no wallet data or provider counters in the result.
BEGIN;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_status_reader;
GRANT SELECT (id,account_id,chain,consent_version) ON sigil_cloud.watches TO sigil_cloud_status_reader;
GRANT SELECT (watch_id,state,due_at,last_error) ON sigil_cloud.wallet_jobs TO sigil_cloud_status_reader;
GRANT SELECT (watch_id,captured_at) ON sigil_cloud.wallet_snapshots TO sigil_cloud_status_reader;
GRANT SELECT (profile,enabled,blocked_until) ON sigil_cloud.provider_budgets TO sigil_cloud_status_reader;
CREATE POLICY own_status_watch ON sigil_cloud.watches FOR SELECT TO sigil_cloud_status_reader
  USING (account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid);

CREATE FUNCTION sigil_cloud.own_monitoring_status(pilot boolean)
RETURNS TABLE(watch_id uuid,state text,last_success_at timestamptz,next_due_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
  SELECT w.id, CASE
    WHEN w.chain NOT IN ('solana:mainnet-beta','solana:devnet') OR w.consent_version <> 'cloud-watch-v1' THEN 'unsupported'
    WHEN NOT pilot OR b.enabled IS NOT TRUE THEN 'paused'
    WHEN b.blocked_until>statement_timestamp() OR j.state='dead' OR j.last_error IS NOT NULL THEN 'degraded'
    WHEN s.captured_at IS NULL THEN 'pending'
    WHEN s.captured_at NOT BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp() THEN 'stale'
    ELSE 'current'
  END, s.captured_at, CASE WHEN pilot AND b.enabled AND j.state='queued'
    AND w.chain IN ('solana:mainnet-beta','solana:devnet') AND w.consent_version='cloud-watch-v1'
    THEN greatest(j.due_at,b.blocked_until) END
  FROM sigil_cloud.watches w
  LEFT JOIN sigil_cloud.wallet_jobs j ON j.watch_id=w.id
  LEFT JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=w.id
  LEFT JOIN sigil_cloud.provider_budgets b ON b.profile='solana-staging'
  WHERE w.account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid
  ORDER BY w.id LIMIT 100;
$$;
ALTER FUNCTION sigil_cloud.own_monitoring_status(boolean) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.own_monitoring_status(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.own_monitoring_status(boolean) TO sigil_cloud_app;
COMMIT;
