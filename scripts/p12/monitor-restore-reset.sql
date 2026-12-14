-- Inserted into the guarded offline synthetic P11 replay transaction only.
DO $$
BEGIN
  IF current_database() <> 'sigil_p11_restored' OR current_user <> 'postgres'
    OR EXISTS (
      SELECT 1 FROM pg_roles WHERE rolname IN (
        'sigil_cloud_worker','sigil_cloud_rule_writer','sigil_cloud_acquisition','sigil_cloud_status_reader','sigil_cloud_retention_owner'
      ) AND has_database_privilege(rolname,current_database(),'CONNECT')
    ) OR EXISTS (
      SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND backend_type='client backend' AND pid<>pg_backend_pid()
    ) THEN
    RAISE EXCEPTION 'P12 monitoring runtime roles must be closed before replay';
  END IF;
END $$;

-- Cascades remove snapshots, projections, correlation work and both outboxes.
DELETE FROM sigil_cloud.wallet_jobs;
UPDATE sigil_cloud.delegate_fanout_cursors SET done=true, after_watch=NULL;
UPDATE sigil_cloud.provider_budgets SET enabled=false;
DELETE FROM sigil_cloud.monitor_worker_health;
DELETE FROM sigil_cloud.monitor_source_health;
UPDATE sigil_cloud.staging_monitor_cadence SET enabled=false;
DELETE FROM sigil_cloud.staging_monitor_cohort;
