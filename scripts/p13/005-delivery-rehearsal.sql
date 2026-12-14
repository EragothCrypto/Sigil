-- Local synthetic fixture only. No provider, destination, payload or automatic invocation.
BEGIN;
CREATE ROLE sigil_cloud_delivery_rehearsal NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE sigil_cloud_delivery_rehearsal_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA sigil_cloud TO sigil_cloud_delivery_rehearsal,sigil_cloud_delivery_rehearsal_owner;

CREATE TABLE sigil_cloud.delivery_rehearsal_jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  watch_id uuid NOT NULL,
  cluster text NOT NULL DEFAULT 'devnet' CHECK (cluster='devnet'),
  threat_id text NOT NULL CHECK (threat_id LIKE 'synthetic-%'),
  version bigint NOT NULL,
  phase text NOT NULL DEFAULT 'initial' CHECK (phase IN ('initial','reminder')),
  due_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  lease_until timestamptz,
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','accepted','failed','cancelled')),
  UNIQUE (watch_id,cluster,threat_id,version,phase),
  FOREIGN KEY (watch_id,cluster,threat_id,version)
    REFERENCES sigil_cloud.inbox_items(watch_id,cluster,threat_id,version) ON DELETE CASCADE,
  CHECK ((state='running')=(lease_until IS NOT NULL)),
  CHECK (isfinite(due_at) AND isfinite(expires_at) AND due_at<expires_at AND expires_at-due_at<=interval '72 hours')
);
CREATE INDEX rehearsal_ready ON sigil_cloud.delivery_rehearsal_jobs(due_at,id) WHERE state='queued';
CREATE INDEX rehearsal_expired ON sigil_cloud.delivery_rehearsal_jobs(lease_until,id) WHERE state='running';

CREATE TABLE sigil_cloud.delivery_rehearsal_attempts (
  job_id bigint NOT NULL REFERENCES sigil_cloud.delivery_rehearsal_jobs(id) ON DELETE CASCADE,
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  finished_at timestamptz,
  outcome text CHECK (outcome IN ('accepted','retry','permanent','unknown','retry_limit','expired')),
  PRIMARY KEY (job_id,attempt),
  CHECK ((outcome IS NULL)=(finished_at IS NULL))
);
REVOKE ALL ON sigil_cloud.delivery_rehearsal_jobs,sigil_cloud.delivery_rehearsal_attempts FROM PUBLIC;
GRANT SELECT,UPDATE (state,lease_until,attempt,due_at) ON sigil_cloud.delivery_rehearsal_jobs TO sigil_cloud_delivery_rehearsal_owner;
GRANT SELECT,INSERT,UPDATE (outcome,finished_at) ON sigil_cloud.delivery_rehearsal_attempts TO sigil_cloud_delivery_rehearsal_owner;
GRANT SELECT (watch_id,cluster,threat_id,version,replaced_at,acknowledged_at) ON sigil_cloud.inbox_items TO sigil_cloud_delivery_rehearsal_owner;

CREATE FUNCTION sigil_cloud.claim_delivery_rehearsal() RETURNS TABLE(job_id bigint,version bigint,attempt integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
  WITH candidate AS (
    SELECT j.id FROM sigil_cloud.delivery_rehearsal_jobs j
    JOIN sigil_cloud.inbox_items i USING (watch_id,cluster,threat_id,version)
    WHERE j.state='queued' AND j.attempt<3 AND j.due_at<=statement_timestamp() AND j.expires_at>statement_timestamp()
      AND i.replaced_at IS NULL AND (j.phase='initial' OR i.acknowledged_at IS NULL)
    ORDER BY j.due_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1
  ), claimed AS (
    UPDATE sigil_cloud.delivery_rehearsal_jobs j SET state='running',attempt=j.attempt+1,
      lease_until=least(j.expires_at,statement_timestamp()+interval '1 minute')
    FROM candidate WHERE j.id=candidate.id RETURNING j.id,j.version,j.attempt
  ), recorded AS (
    INSERT INTO sigil_cloud.delivery_rehearsal_attempts(job_id,attempt)
    SELECT c.id,c.attempt FROM claimed c RETURNING job_id,attempt
  )
  SELECT c.id,c.version,c.attempt FROM claimed c JOIN recorded r ON (r.job_id,r.attempt)=(c.id,c.attempt)
$$;

CREATE FUNCTION sigil_cloud.finish_delivery_rehearsal(target bigint,fence integer,result text,next_due timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
DECLARE effective text:=result;
BEGIN
  IF result IS NULL OR result NOT IN ('accepted','retry','permanent','unknown')
    OR (result='retry' AND (next_due IS NULL OR NOT isfinite(next_due) OR next_due<=statement_timestamp()))
    OR (result<>'retry' AND next_due IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid rehearsal outcome' USING ERRCODE='22023';
  END IF;
  UPDATE sigil_cloud.delivery_rehearsal_jobs AS j
    SET state=CASE WHEN result='accepted' THEN 'accepted'
      WHEN result='retry' AND j.attempt<3 AND next_due<j.expires_at THEN 'queued' ELSE 'failed' END,
      due_at=CASE WHEN result='retry' AND j.attempt<3 AND next_due<j.expires_at THEN next_due ELSE j.due_at END,
      lease_until=NULL
    WHERE j.id=target AND j.attempt=fence AND j.state='running' AND j.lease_until>statement_timestamp()
    RETURNING CASE WHEN result='retry' AND j.state='failed'
      THEN CASE WHEN j.attempt>=3 THEN 'retry_limit' ELSE 'expired' END ELSE result END INTO effective;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE sigil_cloud.delivery_rehearsal_attempts AS a SET outcome=effective,finished_at=statement_timestamp()
    WHERE a.job_id=target AND a.attempt=fence AND a.outcome IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing rehearsal attempt'; END IF;
  RETURN true;
END $$;

CREATE FUNCTION sigil_cloud.reap_delivery_rehearsal(batch integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
DECLARE finished integer;
BEGIN
  IF batch IS NULL OR batch<1 OR batch>20 THEN RAISE EXCEPTION 'invalid rehearsal batch' USING ERRCODE='22023'; END IF;
  WITH expired AS (
    SELECT id FROM sigil_cloud.delivery_rehearsal_jobs
    WHERE state='running' AND lease_until<=statement_timestamp()
    ORDER BY lease_until,id FOR UPDATE SKIP LOCKED LIMIT batch
  ), stopped AS (
    UPDATE sigil_cloud.delivery_rehearsal_jobs j SET state='failed',lease_until=NULL
    FROM expired WHERE j.id=expired.id RETURNING j.id,j.attempt
  )
  UPDATE sigil_cloud.delivery_rehearsal_attempts a SET outcome='unknown',finished_at=statement_timestamp()
    FROM stopped s WHERE (a.job_id,a.attempt)=(s.id,s.attempt);
  GET DIAGNOSTICS finished=ROW_COUNT;
  RETURN finished;
END $$;

CREATE FUNCTION sigil_cloud.cancel_obsolete_delivery_rehearsal(batch integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
DECLARE cancelled integer;
BEGIN
  IF batch IS NULL OR batch<1 OR batch>20 THEN RAISE EXCEPTION 'invalid rehearsal batch' USING ERRCODE='22023'; END IF;
  WITH obsolete AS (
    SELECT j.id FROM sigil_cloud.delivery_rehearsal_jobs j
    JOIN sigil_cloud.inbox_items i USING (watch_id,cluster,threat_id,version)
    WHERE j.state='queued' AND (i.replaced_at IS NOT NULL OR (j.phase='reminder' AND i.acknowledged_at IS NOT NULL))
    ORDER BY j.due_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT batch
  )
  UPDATE sigil_cloud.delivery_rehearsal_jobs j SET state='cancelled'
  FROM obsolete WHERE j.id=obsolete.id;
  GET DIAGNOSTICS cancelled=ROW_COUNT;
  RETURN cancelled;
END $$;

ALTER FUNCTION sigil_cloud.claim_delivery_rehearsal() OWNER TO sigil_cloud_delivery_rehearsal_owner;
ALTER FUNCTION sigil_cloud.finish_delivery_rehearsal(bigint,integer,text,timestamptz) OWNER TO sigil_cloud_delivery_rehearsal_owner;
ALTER FUNCTION sigil_cloud.reap_delivery_rehearsal(integer) OWNER TO sigil_cloud_delivery_rehearsal_owner;
ALTER FUNCTION sigil_cloud.cancel_obsolete_delivery_rehearsal(integer) OWNER TO sigil_cloud_delivery_rehearsal_owner;
REVOKE ALL ON FUNCTION sigil_cloud.claim_delivery_rehearsal(),
  sigil_cloud.finish_delivery_rehearsal(bigint,integer,text,timestamptz),sigil_cloud.reap_delivery_rehearsal(integer),
  sigil_cloud.cancel_obsolete_delivery_rehearsal(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.claim_delivery_rehearsal(),
  sigil_cloud.finish_delivery_rehearsal(bigint,integer,text,timestamptz),sigil_cloud.reap_delivery_rehearsal(integer),
  sigil_cloud.cancel_obsolete_delivery_rehearsal(integer)
  TO sigil_cloud_delivery_rehearsal;
COMMIT;
