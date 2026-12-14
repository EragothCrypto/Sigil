-- Isolated synthetic staging only. No pricing, payment state, or automatic enrollment.
BEGIN;
CREATE TABLE sigil_cloud.local_entitlements (
  account_id uuid PRIMARY KEY REFERENCES sigil_cloud.accounts(id) ON DELETE CASCADE,
  tier text NOT NULL CHECK (tier IN ('compact_test','expanded_test')),
  expires_at timestamptz NOT NULL
);
ALTER TABLE sigil_cloud.local_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE sigil_cloud.local_entitlements FORCE ROW LEVEL SECURITY;
REVOKE ALL ON sigil_cloud.local_entitlements FROM PUBLIC;
GRANT SELECT ON sigil_cloud.local_entitlements TO sigil_cloud_status_reader;
CREATE POLICY own_local_entitlements ON sigil_cloud.local_entitlements FOR SELECT TO sigil_cloud_status_reader
  USING (account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid);

CREATE FUNCTION sigil_cloud.local_test_policy(tier text)
RETURNS TABLE(wallet_limit integer, interval_hours integer)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT p.wallet_limit,p.interval_hours FROM (VALUES
    ('compact_test',3,48),('expanded_test',10,24)
  ) AS p(profile,wallet_limit,interval_hours) WHERE p.profile=tier;
$$;
REVOKE ALL ON FUNCTION sigil_cloud.local_test_policy(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.local_test_policy(text) TO sigil_cloud_status_reader;

CREATE FUNCTION sigil_cloud.own_local_entitlements()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('version','local-entitlements-v1',
    'state',CASE WHEN e.expires_at>statement_timestamp() THEN 'ready' ELSE 'expired' END,
    'tier',e.tier,'walletLimit',p.wallet_limit,'intervalHours',p.interval_hours)
  FROM sigil_cloud.local_entitlements e CROSS JOIN LATERAL sigil_cloud.local_test_policy(e.tier) p
  WHERE e.account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid;
$$;
ALTER FUNCTION sigil_cloud.own_local_entitlements() OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.own_local_entitlements() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.own_local_entitlements() TO sigil_cloud_app;
COMMIT;
