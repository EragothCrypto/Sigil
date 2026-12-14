-- Isolated staging. No tenant grants, delivery destinations, or live trigger.
BEGIN;
CREATE TABLE sigil_cloud.inbox_opt_ins (
  watch_id uuid PRIMARY KEY REFERENCES sigil_cloud.watches(id) ON DELETE CASCADE,
  opted_in_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE sigil_cloud.inbox_items (
  watch_id uuid REFERENCES sigil_cloud.inbox_opt_ins(watch_id) ON DELETE CASCADE,
  cluster text CHECK (cluster IN ('devnet','mainnet-beta')),
  threat_id text CHECK (threat_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  version bigint CHECK (version > 0),
  kind text NOT NULL CHECK (kind IN ('match_observed','match_changed','match_no_longer_observed','attribution_corrected','rule_retracted')),
  observed_at timestamptz NOT NULL,
  replaced_at timestamptz,
  PRIMARY KEY (watch_id,cluster,threat_id,version)
);
CREATE INDEX inbox_active_group ON sigil_cloud.inbox_items(watch_id,cluster,threat_id) WHERE replaced_at IS NULL;

CREATE TABLE sigil_cloud.inbox_outbox_handled (
  watch_id uuid,
  cluster text,
  threat_id text,
  version bigint,
  PRIMARY KEY (watch_id,cluster,threat_id,version),
  FOREIGN KEY (watch_id,cluster,threat_id,version)
    REFERENCES sigil_cloud.delegate_exposure_outbox(watch_id,cluster,threat_id,version) ON DELETE CASCADE
);

REVOKE ALL ON sigil_cloud.inbox_opt_ins,sigil_cloud.inbox_items,sigil_cloud.inbox_outbox_handled FROM PUBLIC;
GRANT SELECT ON sigil_cloud.inbox_opt_ins TO sigil_cloud_worker;
GRANT SELECT,INSERT ON sigil_cloud.inbox_items,sigil_cloud.inbox_outbox_handled TO sigil_cloud_worker;
GRANT UPDATE (replaced_at) ON sigil_cloud.inbox_items TO sigil_cloud_worker;
COMMIT;
