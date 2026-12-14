-- Detached staging only. The worker never gets unrestricted access to watch addresses.
BEGIN;

GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_acquisition;
GRANT SELECT (id, chain, address, consent_version) ON sigil_cloud.watches TO sigil_cloud_acquisition;
GRANT SELECT (watch_id, state, fence, lease_until) ON sigil_cloud.wallet_jobs TO sigil_cloud_acquisition;
CREATE POLICY acquisition_solana_watch ON sigil_cloud.watches FOR SELECT TO sigil_cloud_acquisition
  USING (chain IN ('solana:mainnet-beta','solana:devnet') AND consent_version = 'cloud-watch-v1');

CREATE FUNCTION sigil_cloud.authorized_solana_watch(requested_watch uuid, requested_fence bigint)
RETURNS TABLE(wallet text, cluster text)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.address, split_part(w.chain, ':', 2)
  FROM sigil_cloud.wallet_jobs j JOIN sigil_cloud.watches w ON w.id = j.watch_id
  WHERE j.watch_id = requested_watch AND j.fence = requested_fence
    AND j.state = 'leased' AND j.lease_until > clock_timestamp()
$$;
ALTER FUNCTION sigil_cloud.authorized_solana_watch(uuid,bigint) OWNER TO sigil_cloud_acquisition;
REVOKE ALL ON FUNCTION sigil_cloud.authorized_solana_watch(uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.authorized_solana_watch(uuid,bigint) TO sigil_cloud_worker;

CREATE TABLE sigil_cloud.wallet_snapshots (
  watch_id uuid PRIMARY KEY REFERENCES sigil_cloud.wallet_jobs(watch_id) ON DELETE CASCADE,
  fence bigint NOT NULL CHECK (fence > 0),
  legacy_slot bigint NOT NULL CHECK (legacy_slot >= 0),
  token2022_slot bigint NOT NULL CHECK (token2022_slot >= 0),
  captured_at timestamptz NOT NULL,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object' AND octet_length(evidence::text) <= 131072)
);
REVOKE ALL ON sigil_cloud.wallet_snapshots FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON sigil_cloud.wallet_snapshots TO sigil_cloud_worker;

COMMIT;
