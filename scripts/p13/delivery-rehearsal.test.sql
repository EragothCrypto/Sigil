-- All records here are synthetic and the transaction is rolled back.
BEGIN;
INSERT INTO sigil_cloud.accounts(id,oidc_issuer,oidc_subject) VALUES
 ('13000000-0000-4000-8000-000000000001','https://p13.example.test','delivery-rehearsal');
INSERT INTO sigil_cloud.watches(id,account_id,chain,address,label,consent_version)
 VALUES ('13000000-0000-4000-8000-000000000002','13000000-0000-4000-8000-000000000001',
   'solana:devnet','11111111111111111111111111111111','Synthetic rehearsal','cloud-watch-v1');
INSERT INTO sigil_cloud.inbox_opt_ins(watch_id) VALUES ('13000000-0000-4000-8000-000000000002');
INSERT INTO sigil_cloud.inbox_items(watch_id,cluster,threat_id,version,kind,observed_at)
 SELECT '13000000-0000-4000-8000-000000000002','devnet','synthetic-delivery',n,'match_observed',clock_timestamp()
 FROM generate_series(1,5) n;
INSERT INTO sigil_cloud.delivery_rehearsal_jobs(watch_id,threat_id,version,due_at,expires_at)
 SELECT watch_id,threat_id,version,statement_timestamp()-interval '1 minute',statement_timestamp()+interval '1 day'
 FROM sigil_cloud.inbox_items WHERE threat_id='synthetic-delivery' AND version<5 ORDER BY version;

SET LOCAL ROLE sigil_cloud_app;
DO $$
BEGIN
  BEGIN
    PERFORM sigil_cloud.claim_delivery_rehearsal();
    RAISE EXCEPTION 'cloud app can claim rehearsals';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET LOCAL ROLE sigil_cloud_delivery_rehearsal;
DO $$
DECLARE job record;
BEGIN
  SELECT * INTO STRICT job FROM sigil_cloud.claim_delivery_rehearsal();
  IF job.version<>1 OR job.attempt<>1 THEN RAISE EXCEPTION 'invalid first claim'; END IF;
  IF sigil_cloud.finish_delivery_rehearsal(job.job_id,job.attempt+1,'accepted',NULL) THEN
    RAISE EXCEPTION 'foreign attempt was accepted';
  END IF;
  IF NOT sigil_cloud.finish_delivery_rehearsal(job.job_id,job.attempt,'retry',clock_timestamp()+interval '5 minutes') THEN
    RAISE EXCEPTION 'retry was not recorded';
  END IF;
  SELECT * INTO STRICT job FROM sigil_cloud.claim_delivery_rehearsal();
  IF job.version<>2 THEN RAISE EXCEPTION 'claim ignored the retry deadline'; END IF;
  IF NOT sigil_cloud.finish_delivery_rehearsal(job.job_id,job.attempt,'unknown',NULL) THEN
    RAISE EXCEPTION 'unknown outcome not recorded';
  END IF;
  SELECT * INTO STRICT job FROM sigil_cloud.claim_delivery_rehearsal();
  IF job.version<>3 THEN RAISE EXCEPTION 'terminal outcome got retried'; END IF;
END $$;
RESET ROLE;
UPDATE sigil_cloud.delivery_rehearsal_jobs SET lease_until=clock_timestamp()-interval '1 second'
 WHERE version=3 AND threat_id='synthetic-delivery';
SET LOCAL ROLE sigil_cloud_delivery_rehearsal;
DO $$
DECLARE job record;
BEGIN
  IF sigil_cloud.reap_delivery_rehearsal(1)<>1 THEN RAISE EXCEPTION 'lease recovery failed'; END IF;
  SELECT * INTO STRICT job FROM sigil_cloud.claim_delivery_rehearsal();
  IF job.version<>4 THEN RAISE EXCEPTION 'expired claim was repeated'; END IF;
  PERFORM set_config('sigil.test.delivery_claim', job.job_id::text, true);
END $$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sigil_cloud.delivery_rehearsal_attempts
    WHERE outcome='unknown' AND job_id IN (SELECT id FROM sigil_cloud.delivery_rehearsal_jobs WHERE version=3)) THEN
    RAISE EXCEPTION 'lost claim was not recorded as unknown';
  END IF;
END $$;
INSERT INTO sigil_cloud.delivery_rehearsal_jobs(watch_id,threat_id,version,phase,due_at,expires_at)
 SELECT watch_id,threat_id,version,phase,statement_timestamp(),statement_timestamp()+interval '1 day'
 FROM sigil_cloud.inbox_items CROSS JOIN (VALUES ('initial'),('reminder')) AS phases(phase)
 WHERE threat_id='synthetic-delivery' AND version=5;
UPDATE sigil_cloud.inbox_items SET replaced_at=statement_timestamp() WHERE threat_id='synthetic-delivery' AND version=1;
UPDATE sigil_cloud.inbox_items SET acknowledged_at=statement_timestamp() WHERE threat_id='synthetic-delivery' AND version=5;
SET LOCAL ROLE sigil_cloud_delivery_rehearsal;
DO $$
DECLARE job record; expected integer;
BEGIN
  FOREACH expected IN ARRAY ARRAY[1,1,0] LOOP
    IF sigil_cloud.cancel_obsolete_delivery_rehearsal(1)<>expected THEN
      RAISE EXCEPTION 'queued cancellation did not observe the bounded batch';
    END IF;
  END LOOP;
  SELECT * INTO STRICT job FROM sigil_cloud.claim_delivery_rehearsal();
  IF job.version<>5 THEN RAISE EXCEPTION 'acknowledgement incorrectly suppressed the initial attempt'; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT count(*) FROM sigil_cloud.delivery_rehearsal_jobs WHERE state='cancelled')<>2
    OR (SELECT count(*) FROM sigil_cloud.delivery_rehearsal_jobs WHERE version=4 AND state='running')<>1 THEN
    RAISE EXCEPTION 'cancellation changed a running job or lost the terminal state';
  END IF;
  IF EXISTS (SELECT 1 FROM sigil_cloud.delivery_rehearsal_attempts a JOIN sigil_cloud.delivery_rehearsal_jobs j ON a.job_id=j.id
    WHERE j.version=5 AND j.phase='reminder') THEN RAISE EXCEPTION 'cancelled reminder created an attempt'; END IF;
END $$;
DELETE FROM sigil_cloud.inbox_opt_ins WHERE watch_id='13000000-0000-4000-8000-000000000002';
SET LOCAL ROLE sigil_cloud_delivery_rehearsal;
DO $$
BEGIN
  IF sigil_cloud.finish_delivery_rehearsal(current_setting('sigil.test.delivery_claim')::bigint,1,'accepted',NULL) THEN
    RAISE EXCEPTION 'late attempt survived opt-out';
  END IF;
  IF EXISTS (SELECT 1 FROM sigil_cloud.claim_delivery_rehearsal()) THEN RAISE EXCEPTION 'opt-out left jobs'; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sigil_cloud.delivery_rehearsal_attempts) THEN RAISE EXCEPTION 'opt-out left attempts'; END IF;
END $$;
INSERT INTO sigil_cloud.inbox_opt_ins(watch_id) VALUES ('13000000-0000-4000-8000-000000000002');
INSERT INTO sigil_cloud.inbox_items(watch_id,cluster,threat_id,version,kind,observed_at)
 VALUES ('13000000-0000-4000-8000-000000000002','devnet','synthetic-erasure',1,'match_observed',clock_timestamp());
INSERT INTO sigil_cloud.delivery_rehearsal_jobs(watch_id,threat_id,version,due_at,expires_at)
 VALUES ('13000000-0000-4000-8000-000000000002','synthetic-erasure',1,statement_timestamp(),statement_timestamp()+interval '1 day');
SET LOCAL ROLE sigil_cloud_delivery_rehearsal;
SELECT job_id FROM sigil_cloud.claim_delivery_rehearsal();
RESET ROLE;
DELETE FROM sigil_cloud.accounts WHERE id='13000000-0000-4000-8000-000000000001';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sigil_cloud.delivery_rehearsal_jobs) OR EXISTS (SELECT 1 FROM sigil_cloud.delivery_rehearsal_attempts)
    THEN RAISE EXCEPTION 'account erasure left rehearsal records'; END IF;
END $$;
ROLLBACK;
