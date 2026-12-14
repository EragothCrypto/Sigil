-- Detached synthetic cohort and UTC daily tick. No scheduler or live transport.
BEGIN;
CREATE TABLE sigil_cloud.staging_monitor_cadence (
  profile text PRIMARY KEY CHECK (profile='solana-staging'),
  enabled boolean NOT NULL DEFAULT false,
  last_generation bigint NOT NULL DEFAULT 0 CHECK (last_generation>=0)
);
CREATE TABLE sigil_cloud.staging_monitor_cohort (
  position integer PRIMARY KEY CHECK (position BETWEEN 1 AND 100),
  watch_id uuid NOT NULL UNIQUE REFERENCES sigil_cloud.watches(id) ON DELETE CASCADE
);
INSERT INTO sigil_cloud.staging_monitor_cadence(profile) VALUES ('solana-staging');
REVOKE ALL ON sigil_cloud.staging_monitor_cadence,sigil_cloud.staging_monitor_cohort FROM PUBLIC;
GRANT SELECT,UPDATE (last_generation) ON sigil_cloud.staging_monitor_cadence TO sigil_cloud_worker;
GRANT SELECT (watch_id) ON sigil_cloud.staging_monitor_cohort TO sigil_cloud_worker,sigil_cloud_acquisition;
CREATE FUNCTION sigil_cloud.staging_cadence_cohort()
RETURNS TABLE(watch_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
  SELECT c.watch_id FROM sigil_cloud.staging_monitor_cohort c JOIN sigil_cloud.watches w ON w.id=c.watch_id
  WHERE w.chain='solana:devnet' AND w.consent_version='cloud-watch-v1';
$$;
ALTER FUNCTION sigil_cloud.staging_cadence_cohort() OWNER TO sigil_cloud_acquisition;
REVOKE ALL ON FUNCTION sigil_cloud.staging_cadence_cohort() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.staging_cadence_cohort() TO sigil_cloud_worker;
COMMIT;
