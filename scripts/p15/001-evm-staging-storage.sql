-- Isolated staging only. No production migration or default-on execution.
BEGIN;

ALTER TABLE sigil_cloud.provider_budgets DROP CONSTRAINT provider_budgets_profile_check;
ALTER TABLE sigil_cloud.provider_budgets ADD CHECK (profile IN ('solana-staging','evm-staging'));
INSERT INTO sigil_cloud.provider_budgets(profile,unit_cap) VALUES ('evm-staging',48);
ALTER TABLE sigil_cloud.wallet_snapshots
  ALTER COLUMN legacy_slot DROP NOT NULL, ALTER COLUMN token2022_slot DROP NOT NULL,
  ADD COLUMN evm_block bigint, ADD COLUMN evm_block_hash text;
ALTER TABLE sigil_cloud.wallet_snapshot_revisions
  ALTER COLUMN legacy_slot DROP NOT NULL, ALTER COLUMN token2022_slot DROP NOT NULL,
  ADD COLUMN evm_block bigint, ADD COLUMN evm_block_hash text;
ALTER TABLE sigil_cloud.wallet_snapshots ADD CHECK (
  (evm_block IS NULL AND evm_block_hash IS NULL AND legacy_slot IS NOT NULL AND token2022_slot IS NOT NULL)
  OR (evm_block IS NOT NULL AND evm_block>=0 AND evm_block_hash IS NOT NULL AND evm_block_hash ~ '^0x[a-f0-9]{64}$'
    AND legacy_slot IS NULL AND token2022_slot IS NULL AND cluster IS NULL
    AND coalesce(evidence->>'version','')='evm-permissions-v2'));
ALTER TABLE sigil_cloud.wallet_snapshot_revisions ADD CHECK (
  (evm_block IS NULL AND evm_block_hash IS NULL AND legacy_slot IS NOT NULL AND token2022_slot IS NOT NULL)
  OR (evm_block IS NOT NULL AND evm_block>=0 AND evm_block_hash IS NOT NULL AND evm_block_hash ~ '^0x[a-f0-9]{64}$'
    AND legacy_slot IS NULL AND token2022_slot IS NULL AND coalesce(evidence->>'version','')='evm-permissions-v2'));

CREATE POLICY acquisition_evm_watch ON sigil_cloud.watches FOR SELECT TO sigil_cloud_acquisition
  USING (chain='eip155:1' AND consent_version='cloud-watch-v1');
-- The acquisition role can now see both chains through RLS. Keep each entry
-- point explicitly chain-scoped, even when a caller holds a valid shared lease.
CREATE OR REPLACE FUNCTION sigil_cloud.authorized_solana_watch(requested_watch uuid, requested_fence bigint)
RETURNS TABLE(wallet text, cluster text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT w.address, split_part(w.chain, ':', 2)
  FROM sigil_cloud.wallet_jobs j JOIN sigil_cloud.watches w ON w.id=j.watch_id
  WHERE j.watch_id=requested_watch AND j.fence=requested_fence AND j.state='leased'
    AND j.lease_until>clock_timestamp() AND w.chain IN ('solana:mainnet-beta','solana:devnet')
    AND w.consent_version='cloud-watch-v1';
$$;
CREATE FUNCTION sigil_cloud.evm_staging_cohort()
RETURNS TABLE(watch_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT c.watch_id FROM sigil_cloud.staging_monitor_cohort c
    JOIN sigil_cloud.watches w ON w.id=c.watch_id
  WHERE w.chain='eip155:1' AND w.consent_version='cloud-watch-v1';
$$;
CREATE FUNCTION sigil_cloud.authorized_evm_watch(requested_watch uuid, requested_fence bigint)
RETURNS TABLE(wallet text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT w.address FROM sigil_cloud.wallet_jobs j JOIN sigil_cloud.watches w ON w.id=j.watch_id
    JOIN sigil_cloud.staging_monitor_cohort c ON c.watch_id=w.id
  WHERE j.watch_id=requested_watch AND j.fence=requested_fence AND j.state='leased'
    AND j.lease_until>clock_timestamp() AND w.chain='eip155:1' AND w.consent_version='cloud-watch-v1';
$$;
ALTER FUNCTION sigil_cloud.evm_staging_cohort() OWNER TO sigil_cloud_acquisition;
ALTER FUNCTION sigil_cloud.authorized_evm_watch(uuid,bigint) OWNER TO sigil_cloud_acquisition;
REVOKE ALL ON FUNCTION sigil_cloud.evm_staging_cohort(), sigil_cloud.authorized_evm_watch(uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.evm_staging_cohort(), sigil_cloud.authorized_evm_watch(uuid,bigint) TO sigil_cloud_worker;

GRANT SELECT (evidence) ON sigil_cloud.wallet_snapshots TO sigil_cloud_status_reader;
CREATE FUNCTION sigil_cloud.own_unified_monitoring_status(solana_pilot boolean, evm_pilot boolean)
RETURNS TABLE(watch_id uuid,state text,last_success_at timestamptz,next_due_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT w.id, CASE
    WHEN w.chain<>'eip155:1' THEN original.state
    WHEN w.consent_version<>'cloud-watch-v1' THEN 'unsupported'
    WHEN NOT evm_pilot OR b.enabled IS NOT TRUE THEN 'paused'
    WHEN b.blocked_until>statement_timestamp() OR j.state='dead' OR j.last_error IS NOT NULL
      OR s.evidence->>'status' IN ('partial','unavailable')
      OR s.evidence#>>'{discovery,coverage}' IN ('partial','unavailable')
      OR s.evidence#>>'{proxy,comparison}'='incomplete' THEN 'degraded'
    WHEN s.captured_at IS NULL THEN 'pending'
    WHEN s.captured_at NOT BETWEEN statement_timestamp()-interval '2 minutes' AND statement_timestamp() THEN 'stale'
    ELSE 'current'
  END, CASE WHEN w.chain<>'eip155:1' THEN original.last_success_at
    WHEN s.evidence->>'status'<>'unavailable' THEN s.captured_at END,
  CASE WHEN w.chain<>'eip155:1' THEN original.next_due_at
    WHEN evm_pilot AND b.enabled AND j.state='queued' THEN greatest(j.due_at,b.blocked_until) END
  FROM sigil_cloud.own_monitoring_status(solana_pilot) original
    JOIN sigil_cloud.watches w ON w.id=original.watch_id
    LEFT JOIN sigil_cloud.wallet_jobs j ON j.watch_id=w.id
    LEFT JOIN sigil_cloud.wallet_snapshots s ON s.watch_id=w.id
    LEFT JOIN sigil_cloud.provider_budgets b ON b.profile='evm-staging'
  ORDER BY w.id;
$$;
ALTER FUNCTION sigil_cloud.own_unified_monitoring_status(boolean,boolean) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.own_unified_monitoring_status(boolean,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.own_unified_monitoring_status(boolean,boolean) TO sigil_cloud_app;
COMMIT;
