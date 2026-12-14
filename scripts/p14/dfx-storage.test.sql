BEGIN;
INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES
 ('14000000-0000-4000-8000-000000000001','https://p14.example.test','storage-owner'),
 ('14000000-0000-4000-8000-000000000002','https://p14.example.test','foreign');
INSERT INTO sigil_cloud.watches(id,account_id,chain,address,label,consent_version) VALUES
 ('14000000-0000-4000-8000-000000000003','14000000-0000-4000-8000-000000000001',
 'solana:mainnet-beta','11111111111111111111111111111111','Synthetic DFX position','cloud-watch-v1'),
 ('14000000-0000-4000-8000-000000000004','14000000-0000-4000-8000-000000000001',
 'solana:devnet','11111111111111111111111111111111','Unsupported Devnet','cloud-watch-v1');

-- Fail a child insert and prove the parent, edge, and earlier history stay unchanged.
ALTER TABLE sigil_cloud.dfx_history_evidence ADD CONSTRAINT synthetic_p14_rollback CHECK (observed_slot<>475000102);
SET LOCAL ROLE sigil_cloud_app;
DO $$
DECLARE target constant uuid:='14000000-0000-4000-8000-000000000003';
DECLARE wallet constant text:='11111111111111111111111111111111';
DECLARE evidence jsonb:=jsonb_build_array(jsonb_build_object('signature',repeat('2',88),'slot',475000100,'invocation','inner'));
DECLARE epoch_old uuid;
DECLARE epoch_new uuid;
DECLARE n bigint;
BEGIN
  PERFORM set_config('sigil_cloud.account_id','14000000-0000-4000-8000-000000000002',true);
  IF sigil_cloud.set_own_dfx_consent(target,true,true) THEN RAISE EXCEPTION 'foreign consent admitted'; END IF;
  IF EXISTS(SELECT 1 FROM sigil_cloud.own_dfx_acquisition(target)) THEN RAISE EXCEPTION 'foreign acquisition admitted'; END IF;
  BEGIN
    PERFORM count(*) FROM sigil_cloud.dfx_snapshots;
    RAISE EXCEPTION 'application role has direct table access';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM set_config('sigil_cloud.account_id','14000000-0000-4000-8000-000000000001',true);
  IF sigil_cloud.set_own_dfx_consent('14000000-0000-4000-8000-000000000004',true,true) THEN RAISE EXCEPTION 'wrong chain admitted'; END IF;
  IF EXISTS(SELECT 1 FROM sigil_cloud.own_dfx_acquisition(target)) THEN RAISE EXCEPTION 'default consent was not off'; END IF;
  IF NOT sigil_cloud.set_own_dfx_consent(target,true,true) THEN RAISE EXCEPTION 'owner consent refused'; END IF;
  SELECT epoch::uuid INTO STRICT epoch_old FROM sigil_cloud.own_dfx_acquisition(target);
  IF NOT sigil_cloud.set_own_dfx_consent(target,true,true) OR
    (SELECT epoch::uuid FROM sigil_cloud.own_dfx_acquisition(target))<>epoch_old THEN RAISE EXCEPTION 'duplicate consent changed epoch'; END IF;
  IF NOT sigil_cloud.persist_own_dfx_snapshot(target,epoch_old,wallet,475000100,475000098,475000099,451496928,'current_position',50,0,1,'partial',evidence)
    THEN RAISE EXCEPTION 'valid result refused'; END IF;
  IF sigil_cloud.persist_own_dfx_snapshot(target,epoch_old,wallet,475000099,475000098,475000099,451496928,'no_match',0,0,0,'bounded','[]') OR
    sigil_cloud.persist_own_dfx_snapshot(target,epoch_old,wallet,475000100,475000098,475000099,451496928,'no_match',0,0,0,'bounded','[]')
    THEN RAISE EXCEPTION 'stale or duplicate slot replaced a snapshot'; END IF;
  IF sigil_cloud.persist_own_dfx_snapshot(target,epoch_old,repeat('2',32),475000101,475000100,475000101,451496928,'no_match',0,0,0,'bounded','[]')
    THEN RAISE EXCEPTION 'wrong wallet accepted'; END IF;
  PERFORM set_config('sigil_cloud.account_id','14000000-0000-4000-8000-000000000002',true);
  IF sigil_cloud.persist_own_dfx_snapshot(target,epoch_old,wallet,475000101,475000100,475000101,451496928,'no_match',0,0,0,'bounded','[]')
    THEN RAISE EXCEPTION 'cross-tenant write accepted'; END IF;
  PERFORM set_config('sigil_cloud.account_id','14000000-0000-4000-8000-000000000001',true);
  BEGIN
    PERFORM sigil_cloud.persist_own_dfx_snapshot(target,epoch_old,wallet,475000102,475000100,475000101,451496928,'no_match',0,0,0,
      'partial',jsonb_set(evidence,'{0,slot}','475000102'));
    RAISE EXCEPTION 'child constraint was bypassed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT account_slot FROM sigil_cloud.dfx_current_edges)<>475000100 OR
     (SELECT count(*) FROM sigil_cloud.dfx_snapshots)<>1 OR
     (SELECT count(*) FROM sigil_cloud.dfx_history_evidence)<>1 THEN RAISE EXCEPTION 'rollback changed evidence'; END IF;
END $$;

SET LOCAL ROLE sigil_cloud_app;
DO $$
DECLARE target constant uuid:='14000000-0000-4000-8000-000000000003';
DECLARE epoch_old uuid;
DECLARE epoch_new uuid;
DECLARE n bigint;
BEGIN
  SELECT epoch::uuid INTO STRICT epoch_old FROM sigil_cloud.own_dfx_acquisition(target);
  FOR n IN 475000103..475000108 LOOP
    IF NOT sigil_cloud.persist_own_dfx_snapshot(target,epoch_old,repeat('1',32),n,n,n,451496928,'no_match',0,0,0,'bounded','[]')
      THEN RAISE EXCEPTION 'fresh scoped negative refused'; END IF;
  END LOOP;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM sigil_cloud.dfx_current_edges) OR (SELECT count(*) FROM sigil_cloud.dfx_snapshots)<>5 OR
     EXISTS(SELECT 1 FROM sigil_cloud.dfx_history_evidence) THEN RAISE EXCEPTION 'bounded snapshots or reverse edge failed'; END IF;
END $$;
SET LOCAL ROLE sigil_cloud_app;
DO $$
DECLARE target constant uuid:='14000000-0000-4000-8000-000000000003';
DECLARE epoch_old uuid;
DECLARE epoch_new uuid;
BEGIN
  SELECT epoch::uuid INTO STRICT epoch_old FROM sigil_cloud.own_dfx_acquisition(target);
  IF NOT sigil_cloud.set_own_dfx_consent(target,true,false) THEN RAISE EXCEPTION 'history opt-out refused'; END IF;
  SELECT epoch::uuid INTO STRICT epoch_new FROM sigil_cloud.own_dfx_acquisition(target);
  IF epoch_old=epoch_new OR
     sigil_cloud.persist_own_dfx_snapshot(target,epoch_old,repeat('1',32),475000109,475000109,475000109,451496928,'no_match',0,0,0,'not_requested','[]') OR
     sigil_cloud.persist_own_dfx_snapshot(target,epoch_new,repeat('1',32),475000109,475000109,475000109,451496928,'no_match',0,0,0,'bounded','[]')
    THEN RAISE EXCEPTION 'old epoch or bypassed history authorization'; END IF;
  IF NOT sigil_cloud.persist_own_dfx_snapshot(target,epoch_new,repeat('1',32),475000109,475000109,475000109,451496928,'no_match',0,0,0,'not_requested','[]')
    THEN RAISE EXCEPTION 'current-only persistence refused'; END IF;
  IF NOT sigil_cloud.set_own_dfx_consent(target,false,false) THEN RAISE EXCEPTION 'full opt-out refused'; END IF;
  IF EXISTS(SELECT 1 FROM sigil_cloud.own_dfx_acquisition(target)) THEN RAISE EXCEPTION 'opt-out left acquisition'; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM sigil_cloud.dfx_snapshots) OR EXISTS(SELECT 1 FROM sigil_cloud.dfx_history_evidence) OR
     EXISTS(SELECT 1 FROM sigil_cloud.dfx_current_edges) THEN RAISE EXCEPTION 'opt-out left private data'; END IF;
END $$;
ROLLBACK;
