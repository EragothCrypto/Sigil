BEGIN;
INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES
  ('14000000-0000-4000-8000-000000000011','https://p14.example.test','archive-owner'),
  ('14000000-0000-4000-8000-000000000012','https://p14.example.test','archive-foreign');
INSERT INTO sigil_cloud.watches(id,account_id,chain,address,label,consent_version)
  VALUES ('14000000-0000-4000-8000-000000000013','14000000-0000-4000-8000-000000000011',
    'solana:mainnet-beta',repeat('1',32),'Synthetic archive','cloud-watch-v1');
INSERT INTO sigil_cloud.dfx_consents(watch_id,include_history,last_account_slot)
  VALUES ('14000000-0000-4000-8000-000000000013',true,475000003);
INSERT INTO sigil_cloud.dfx_snapshots(watch_id,account_slot,deployment_slot,anchor_slot,deployment_read_slot,captured_at,
  state,balance_raw,frozen_raw,account_count,history_coverage)
  SELECT '14000000-0000-4000-8000-000000000013',475000000+n,451496928,475000000+n,475000000+n,
    statement_timestamp()-CASE WHEN n<3 THEN interval '31 days' ELSE interval '3 minutes' END,'current_position',5,0,1,'bounded'
  FROM generate_series(1,3) n;
INSERT INTO sigil_cloud.dfx_history_evidence VALUES
  ('14000000-0000-4000-8000-000000000013',475000003,repeat('2',87),475000002,'top_level');
INSERT INTO sigil_cloud.dfx_current_edges(watch_id,account_slot) VALUES ('14000000-0000-4000-8000-000000000013',475000003);

SET LOCAL ROLE sigil_cloud_app;
DO $$
DECLARE target constant uuid:='14000000-0000-4000-8000-000000000013';
DECLARE archive jsonb;
BEGIN
  PERFORM set_config('sigil_cloud.account_id','14000000-0000-4000-8000-000000000012',true);
  IF sigil_cloud.export_own_dfx(target) IS NOT NULL THEN RAISE EXCEPTION 'cross-tenant archive'; END IF;
  PERFORM set_config('sigil_cloud.account_id','14000000-0000-4000-8000-000000000011',true);
  archive:=sigil_cloud.export_own_dfx(target);
  IF archive IS NULL OR archive->>'latestFresh'<>'false' OR jsonb_array_length(archive->'items')<>1 OR
     archive#>>'{items,0,accountSlot}'<>'475000003' OR archive#>>'{items,0,history,0,invocation}'<>'top_level' OR
     archive ? 'epoch' OR archive ? 'wallet' THEN RAISE EXCEPTION 'invalid scoped archive'; END IF;
  BEGIN
    PERFORM sigil_cloud.prune_dfx_snapshots(1);
    RAISE EXCEPTION 'app role can prune';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SET LOCAL ROLE sigil_cloud_cleanup;
DO $$
DECLARE expected integer;
BEGIN
  FOREACH expected IN ARRAY ARRAY[1,1,0] LOOP
    IF sigil_cloud.prune_dfx_snapshots(1)<>expected THEN RAISE EXCEPTION 'unbounded cleanup'; END IF;
  END LOOP;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT count(*) FROM sigil_cloud.dfx_snapshots)<>1 OR
     (SELECT count(*) FROM sigil_cloud.dfx_current_edges)<>1 THEN RAISE EXCEPTION 'fresh data not retained'; END IF;
END $$;
DELETE FROM sigil_cloud.accounts WHERE id='14000000-0000-4000-8000-000000000011';
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM sigil_cloud.dfx_snapshots) OR EXISTS(SELECT 1 FROM sigil_cloud.dfx_history_evidence) OR
    EXISTS(SELECT 1 FROM sigil_cloud.dfx_current_edges) OR EXISTS(SELECT 1 FROM sigil_cloud.dfx_consents)
    THEN RAISE EXCEPTION 'account erasure left DFX records'; END IF;
END $$;
ROLLBACK;
