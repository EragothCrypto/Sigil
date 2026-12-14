BEGIN;
INSERT INTO sigil_cloud.accounts (id,oidc_issuer,oidc_subject)
  VALUES ('12000000-0000-4000-8000-000000000001','https://p12-retention.example.test','synthetic');
INSERT INTO sigil_cloud.watches(id,account_id,chain,address,label,consent_version)
  VALUES ('12000000-0000-4000-8000-000000000002','12000000-0000-4000-8000-000000000001',
    'solana:devnet','11111111111111111111111111111111','Synthetic retention','cloud-watch-v1');
INSERT INTO sigil_cloud.wallet_jobs(watch_id,state,attempts,fence)
  VALUES ('12000000-0000-4000-8000-000000000002','done',1,3);
INSERT INTO sigil_cloud.wallet_snapshots(watch_id,fence,legacy_slot,token2022_slot,captured_at,evidence,cluster)
  VALUES ('12000000-0000-4000-8000-000000000002',3,500,501,statement_timestamp()-interval '31 days','{}','devnet');
INSERT INTO sigil_cloud.wallet_snapshot_revisions(watch_id,fence,generation,legacy_slot,token2022_slot,captured_at,evidence)
  SELECT '12000000-0000-4000-8000-000000000002',n,n,500,501,statement_timestamp()-interval '31 days','{}'
  FROM generate_series(1,3) AS n;
INSERT INTO sigil_cloud.delegate_change_outbox(watch_id,fence,event_kind,created_at)
  SELECT watch_id,fence,'delegate_inventory_changed',
    CASE WHEN fence=3 THEN statement_timestamp() ELSE statement_timestamp()-interval '31 days' END
  FROM sigil_cloud.wallet_snapshot_revisions;
INSERT INTO sigil_cloud.delegate_threat_revisions VALUES
  ('devnet','synthetic-retention',1,'retracted',ARRAY[]::text[],ARRAY[]::text[]),
  ('devnet','synthetic-retention',2,'retracted',ARRAY[]::text[],ARRAY[]::text[]);
INSERT INTO sigil_cloud.delegate_threat_heads VALUES ('devnet','synthetic-retention',2);
INSERT INTO sigil_cloud.delegate_fanout_cursors(cluster,threat_id,sequence,created_at)
  SELECT cluster,threat_id,sequence,statement_timestamp()-interval '31 days' FROM sigil_cloud.delegate_threat_revisions;
INSERT INTO sigil_cloud.delegate_exposure_heads(watch_id,cluster,threat_id,revision,snapshot_fence,version,status)
  VALUES ('12000000-0000-4000-8000-000000000002','devnet','synthetic-retention',2,3,2,'retracted');
INSERT INTO sigil_cloud.delegate_exposure_versions(watch_id,cluster,threat_id,revision,snapshot_fence,version,status,matches,evaluated_at)
  SELECT watch_id,cluster,threat_id,n,n+1,n,'retracted','[]',statement_timestamp()-interval '31 days'
  FROM sigil_cloud.delegate_exposure_heads CROSS JOIN generate_series(1,2) AS n;
INSERT INTO sigil_cloud.delegate_exposure_outbox(watch_id,cluster,threat_id,version,revision,event_kind,created_at)
  SELECT watch_id,cluster,threat_id,version,revision,'retracted',statement_timestamp()-interval '31 days'
  FROM sigil_cloud.delegate_exposure_versions;
INSERT INTO sigil_cloud.delegate_correlation_work(watch_id,cluster,threat_id,sequence,queued_at,due_at,state,lease_until,leased_snapshot_fence)
  VALUES
  ('12000000-0000-4000-8000-000000000002','devnet','synthetic-retention',1,now()-interval '31 days',now()-interval '31 days','leased',now()-interval '1 second',2),
  ('12000000-0000-4000-8000-000000000002','devnet','synthetic-retention',2,now()-interval '31 days',now()-interval '31 days','leased',now()+interval '1 minute',3);

SET LOCAL ROLE sigil_cloud_cleanup;
DO $$
DECLARE first jsonb; final jsonb;
BEGIN
  IF has_any_column_privilege(current_user,'sigil_cloud.wallet_snapshots','SELECT') THEN
    RAISE EXCEPTION 'cleanup can read private snapshots';
  END IF;
  BEGIN
    PERFORM sigil_cloud.prune_monitoring(101);
    RAISE EXCEPTION 'invalid batch was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  first := sigil_cloud.prune_monitoring(1);
  IF first <> '{"delegateEvents":1,"exposureEvents":1,"snapshotVersions":1,"exposureVersions":1,"work":1,"cursors":1}'::jsonb THEN
    RAISE EXCEPTION 'unexpected bounded cleanup counts %',first;
  END IF;
  PERFORM sigil_cloud.prune_monitoring(100);
  final := sigil_cloud.prune_monitoring(100);
  IF final <> '{"delegateEvents":0,"exposureEvents":0,"snapshotVersions":0,"exposureVersions":0,"work":0,"cursors":0}'::jsonb THEN
    RAISE EXCEPTION 'cleanup is not repeatable %',final;
  END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT array_agg(fence) FROM sigil_cloud.wallet_snapshot_revisions) IS DISTINCT FROM ARRAY[3::bigint] OR
     (SELECT array_agg(fence) FROM sigil_cloud.delegate_change_outbox) IS DISTINCT FROM ARRAY[3::bigint] OR
     (SELECT array_agg(version) FROM sigil_cloud.delegate_exposure_versions) IS DISTINCT FROM ARRAY[2::bigint] OR
     (SELECT array_agg(sequence) FROM sigil_cloud.delegate_fanout_cursors) IS DISTINCT FROM ARRAY[2::bigint] OR
     (SELECT array_agg(state) FROM sigil_cloud.delegate_correlation_work) IS DISTINCT FROM ARRAY['leased'] OR
     (SELECT count(*) FROM sigil_cloud.wallet_snapshots) <> 1 OR
     (SELECT count(*) FROM sigil_cloud.delegate_threat_revisions) <> 2 THEN
    RAISE EXCEPTION 'retention removed active monitoring state';
  END IF;
END $$;
ROLLBACK;
