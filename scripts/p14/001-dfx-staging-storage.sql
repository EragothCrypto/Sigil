-- Isolated staging only. All records are owned by a watch and cascade on opt-out.
BEGIN;
CREATE TABLE sigil_cloud.dfx_consents (
  watch_id uuid PRIMARY KEY REFERENCES sigil_cloud.watches(id) ON DELETE CASCADE,
  epoch uuid NOT NULL DEFAULT gen_random_uuid(),
  include_history boolean NOT NULL,
  last_account_slot bigint NOT NULL DEFAULT 0 CHECK (last_account_slot>=0),
  opted_in_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE TABLE sigil_cloud.dfx_snapshots (
  watch_id uuid REFERENCES sigil_cloud.dfx_consents(watch_id) ON DELETE CASCADE,
  account_slot bigint CHECK (account_slot>=451496928),
  version text NOT NULL DEFAULT 'dfx-held-v1' CHECK (version='dfx-held-v1'),
  deployment_slot bigint NOT NULL CHECK (deployment_slot=451496928),
  anchor_slot bigint NOT NULL CHECK (anchor_slot>=451496928),
  deployment_read_slot bigint NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  state text NOT NULL CHECK (state IN ('current_position','restricted_position','no_match')),
  balance_raw numeric(22,0) NOT NULL CHECK (balance_raw>=0),
  frozen_raw numeric(22,0) NOT NULL CHECK (frozen_raw>=0),
  account_count integer NOT NULL CHECK (account_count BETWEEN 0 AND 20),
  history_coverage text NOT NULL CHECK (history_coverage IN ('not_requested','bounded','partial','unavailable')),
  PRIMARY KEY (watch_id,account_slot),
  CHECK (anchor_slot<=deployment_read_slot AND deployment_read_slot<=account_slot AND account_slot-anchor_slot<=32),
  CHECK ((state='current_position' AND balance_raw>0) OR
    (state='restricted_position' AND balance_raw=0 AND frozen_raw>0) OR
    (state='no_match' AND balance_raw=0 AND frozen_raw=0)),
  CHECK ((account_count>0)=(balance_raw+frozen_raw>0)),
  CHECK (balance_raw+frozen_raw<=368934881474191032300)
);
CREATE TABLE sigil_cloud.dfx_history_evidence (
  watch_id uuid,
  account_slot bigint,
  signature text CHECK (signature ~ '^[1-9A-HJ-NP-Za-km-z]{64,88}$'),
  observed_slot bigint NOT NULL CHECK (observed_slot>=451496928 AND observed_slot<=account_slot),
  invocation text NOT NULL CHECK (invocation IN ('top_level','inner')),
  PRIMARY KEY (watch_id,account_slot,signature),
  FOREIGN KEY (watch_id,account_slot) REFERENCES sigil_cloud.dfx_snapshots(watch_id,account_slot) ON DELETE CASCADE
);
CREATE TABLE sigil_cloud.dfx_current_edges (
  watch_id uuid PRIMARY KEY,
  account_slot bigint NOT NULL,
  incident text NOT NULL DEFAULT 'drift-2026-04-01-recovery' CHECK (incident='drift-2026-04-01-recovery'),
  FOREIGN KEY (watch_id,account_slot) REFERENCES sigil_cloud.dfx_snapshots(watch_id,account_slot) ON DELETE CASCADE
);
CREATE INDEX dfx_incident_current_edges ON sigil_cloud.dfx_current_edges(incident,account_slot DESC,watch_id);
REVOKE ALL ON sigil_cloud.dfx_consents,sigil_cloud.dfx_snapshots,sigil_cloud.dfx_history_evidence,sigil_cloud.dfx_current_edges FROM PUBLIC;
GRANT SELECT (address) ON sigil_cloud.watches TO sigil_cloud_status_reader;
GRANT SELECT,INSERT,DELETE ON sigil_cloud.dfx_consents,sigil_cloud.dfx_snapshots,
  sigil_cloud.dfx_history_evidence,sigil_cloud.dfx_current_edges TO sigil_cloud_status_reader;
GRANT UPDATE (last_account_slot) ON sigil_cloud.dfx_consents TO sigil_cloud_status_reader;

CREATE FUNCTION sigil_cloud.own_dfx_watch(target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM sigil_cloud.watches WHERE id=target AND chain='solana:mainnet-beta'
    AND consent_version='cloud-watch-v1' AND account_id=NULLIF(current_setting('sigil_cloud.account_id',true),'')::uuid)
$$;
ALTER FUNCTION sigil_cloud.own_dfx_watch(uuid) OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.own_dfx_watch(uuid) FROM PUBLIC;

CREATE FUNCTION sigil_cloud.set_own_dfx_consent(target uuid, enabled boolean, include_history boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,1401));
  IF NOT sigil_cloud.own_dfx_watch(target) OR enabled IS NULL OR include_history IS NULL OR
      (NOT enabled AND include_history) THEN RETURN false; END IF;
  DELETE FROM sigil_cloud.dfx_consents c
    WHERE c.watch_id=target AND (NOT enabled OR c.include_history<>set_own_dfx_consent.include_history);
  IF enabled THEN
    INSERT INTO sigil_cloud.dfx_consents(watch_id,include_history) VALUES(target,include_history) ON CONFLICT DO NOTHING;
  END IF;
  RETURN true;
END $$;

CREATE FUNCTION sigil_cloud.own_dfx_acquisition(target uuid)
RETURNS TABLE(wallet text, epoch text, "includeHistory" boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT w.address,c.epoch::text,c.include_history
  FROM sigil_cloud.dfx_consents c JOIN sigil_cloud.watches w ON w.id=c.watch_id
  WHERE c.watch_id=target AND sigil_cloud.own_dfx_watch(target)
$$;

CREATE FUNCTION sigil_cloud.persist_own_dfx_snapshot(target uuid, expected_epoch uuid, expected_wallet text,
  seen_slot bigint, anchor bigint, version_read bigint, deployment bigint, finding text, amount numeric,
  frozen numeric, accounts integer, coverage text, evidence jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE consent_history boolean;
DECLARE last_slot bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,1401));
  IF NOT sigil_cloud.own_dfx_watch(target) THEN RETURN false; END IF;
  SELECT c.include_history,c.last_account_slot INTO consent_history,last_slot
  FROM sigil_cloud.dfx_consents c JOIN sigil_cloud.watches w ON c.watch_id=w.id
  WHERE c.watch_id=target AND c.epoch=expected_epoch AND w.address=expected_wallet;
  IF NOT FOUND OR NOT consent_history AND coverage<>'not_requested' THEN RETURN false; END IF;
  IF evidence IS NULL OR jsonb_typeof(evidence)<>'array' OR octet_length(evidence::text)>2048 THEN RETURN false; END IF;
  IF jsonb_array_length(evidence)>3 OR
    (coverage NOT IN ('bounded','partial') AND jsonb_array_length(evidence)>0) THEN RETURN false; END IF;
  IF seen_slot IS NULL OR seen_slot<=last_slot THEN RETURN false; END IF;
  INSERT INTO sigil_cloud.dfx_snapshots(watch_id,account_slot,anchor_slot,deployment_read_slot,deployment_slot,
    state,balance_raw,frozen_raw,account_count,history_coverage)
    VALUES(target,seen_slot,anchor,version_read,deployment,finding,amount,frozen,accounts,coverage);
  INSERT INTO sigil_cloud.dfx_history_evidence(watch_id,account_slot,signature,observed_slot,invocation)
    SELECT target,seen_slot,h.signature,h.slot,h.invocation FROM jsonb_to_recordset(evidence)
    AS h(signature text,slot bigint,invocation text);
  DELETE FROM sigil_cloud.dfx_current_edges WHERE watch_id=target;
  IF finding='current_position' THEN
    INSERT INTO sigil_cloud.dfx_current_edges(watch_id,account_slot) VALUES(target,seen_slot);
  END IF;
  DELETE FROM sigil_cloud.dfx_snapshots s WHERE s.watch_id=target AND s.account_slot IN (
    SELECT o.account_slot FROM sigil_cloud.dfx_snapshots o
    WHERE o.watch_id=target ORDER BY o.account_slot DESC OFFSET 5
  );
  UPDATE sigil_cloud.dfx_consents SET last_account_slot=seen_slot WHERE watch_id=target;
  RETURN true;
END $$;

ALTER FUNCTION sigil_cloud.set_own_dfx_consent(uuid,boolean,boolean) OWNER TO sigil_cloud_status_reader;
ALTER FUNCTION sigil_cloud.own_dfx_acquisition(uuid) OWNER TO sigil_cloud_status_reader;
ALTER FUNCTION sigil_cloud.persist_own_dfx_snapshot(uuid,uuid,text,bigint,bigint,bigint,bigint,text,numeric,numeric,integer,text,jsonb)
  OWNER TO sigil_cloud_status_reader;
REVOKE ALL ON FUNCTION sigil_cloud.set_own_dfx_consent(uuid,boolean,boolean),sigil_cloud.own_dfx_acquisition(uuid),
  sigil_cloud.persist_own_dfx_snapshot(uuid,uuid,text,bigint,bigint,bigint,bigint,text,numeric,numeric,integer,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.set_own_dfx_consent(uuid,boolean,boolean),sigil_cloud.own_dfx_acquisition(uuid),
  sigil_cloud.persist_own_dfx_snapshot(uuid,uuid,text,bigint,bigint,bigint,bigint,text,numeric,numeric,integer,text,jsonb) TO sigil_cloud_app;
COMMIT;
