-- Isolated Solana devnet cohort. No production worker or provider activation.
BEGIN;
CREATE ROLE sigil_cloud_entitlement_guard NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_entitlement_guard;
GRANT SELECT (id,account_id,chain,consent_version) ON sigil_cloud.watches TO sigil_cloud_entitlement_guard;
CREATE POLICY local_quota_watch ON sigil_cloud.watches FOR SELECT TO sigil_cloud_entitlement_guard
  USING (chain='solana:devnet' AND consent_version='cloud-watch-v1');
GRANT SELECT (watch_id,state,fence,lease_until) ON sigil_cloud.wallet_jobs TO sigil_cloud_entitlement_guard;
GRANT SELECT (watch_id) ON sigil_cloud.staging_monitor_cohort TO sigil_cloud_entitlement_guard;
GRANT SELECT (profile,enabled) ON sigil_cloud.staging_monitor_cadence,sigil_cloud.provider_budgets TO sigil_cloud_entitlement_guard;
GRANT SELECT ON sigil_cloud.local_entitlements TO sigil_cloud_entitlement_guard;
CREATE POLICY local_quota_policy ON sigil_cloud.local_entitlements FOR SELECT TO sigil_cloud_entitlement_guard USING (true);
GRANT EXECUTE ON FUNCTION sigil_cloud.local_test_policy(text) TO sigil_cloud_entitlement_guard;

CREATE TABLE sigil_cloud.local_scan_starts (
  watch_id uuid PRIMARY KEY REFERENCES sigil_cloud.watches(id) ON DELETE CASCADE,
  fence bigint NOT NULL CHECK (fence>0),
  started_at timestamptz NOT NULL
);
REVOKE ALL ON sigil_cloud.local_scan_starts FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE (fence,started_at) ON sigil_cloud.local_scan_starts TO sigil_cloud_entitlement_guard;

CREATE FUNCTION sigil_cloud.reserve_local_scan(requested_watch uuid, requested_fence bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  owner_id uuid;
  checked_at timestamptz;
  cooldown integer;
  previous_start sigil_cloud.local_scan_starts%ROWTYPE;
BEGIN
  -- The same account lock orders imports, removal, erasure and operator tier edits.
  SELECT w.account_id INTO owner_id FROM sigil_cloud.watches w WHERE w.id=requested_watch;
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text,1101));
  checked_at := clock_timestamp();
  IF NOT EXISTS (
    SELECT 1 FROM sigil_cloud.watches w JOIN sigil_cloud.wallet_jobs j ON j.watch_id=w.id
    JOIN sigil_cloud.staging_monitor_cohort c ON c.watch_id=w.id
    WHERE w.id=requested_watch AND w.account_id=owner_id AND j.state='leased'
      AND j.fence=requested_fence AND j.lease_until>checked_at
      AND EXISTS (SELECT 1 FROM sigil_cloud.staging_monitor_cadence WHERE profile='solana-staging' AND enabled)
      AND EXISTS (SELECT 1 FROM sigil_cloud.provider_budgets WHERE profile='solana-staging' AND enabled)
  ) THEN RETURN 'stale'; END IF;
  SELECT p.interval_hours INTO cooldown
  FROM sigil_cloud.local_entitlements e CROSS JOIN LATERAL sigil_cloud.local_test_policy(e.tier) p
  WHERE e.account_id=owner_id AND e.expires_at>checked_at;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  SELECT * INTO previous_start FROM sigil_cloud.local_scan_starts WHERE watch_id=requested_watch;
  IF FOUND THEN
    IF previous_start.fence>=requested_fence THEN RETURN 'stale'; END IF;
    IF previous_start.started_at+make_interval(hours=>cooldown)>checked_at THEN RETURN 'cooldown'; END IF;
  END IF;
  INSERT INTO sigil_cloud.local_scan_starts(watch_id,fence,started_at) VALUES (requested_watch,requested_fence,checked_at)
  ON CONFLICT (watch_id) DO UPDATE SET fence=excluded.fence,started_at=excluded.started_at;
  RETURN 'reserved';
END;
$$;
ALTER FUNCTION sigil_cloud.reserve_local_scan(uuid,bigint) OWNER TO sigil_cloud_entitlement_guard;
REVOKE ALL ON FUNCTION sigil_cloud.reserve_local_scan(uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.reserve_local_scan(uuid,bigint) TO sigil_cloud_worker;
COMMIT;
