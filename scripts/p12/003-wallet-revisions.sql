-- Detached staging only. The outbox records evidence changes, not delivery or threat decisions.
BEGIN;

ALTER TABLE sigil_cloud.wallet_jobs ADD COLUMN generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0);
GRANT INSERT (generation), UPDATE (generation) ON sigil_cloud.wallet_jobs TO sigil_cloud_worker;

CREATE TABLE sigil_cloud.wallet_snapshot_revisions (
  watch_id uuid REFERENCES sigil_cloud.wallet_jobs(watch_id) ON DELETE CASCADE,
  fence bigint CHECK (fence > 0),
  generation bigint NOT NULL CHECK (generation >= 0),
  legacy_slot bigint NOT NULL CHECK (legacy_slot >= 0),
  token2022_slot bigint NOT NULL CHECK (token2022_slot >= 0),
  captured_at timestamptz NOT NULL,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object' AND octet_length(evidence::text) <= 131072),
  PRIMARY KEY (watch_id, fence),
  UNIQUE (watch_id, generation)
);
CREATE TABLE sigil_cloud.delegate_change_outbox (
  watch_id uuid,
  fence bigint,
  event_kind text NOT NULL CHECK (event_kind = 'delegate_inventory_changed'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (watch_id, fence),
  FOREIGN KEY (watch_id, fence) REFERENCES sigil_cloud.wallet_snapshot_revisions(watch_id, fence) ON DELETE CASCADE
);
CREATE INDEX delegate_outbox_order ON sigil_cloud.delegate_change_outbox(created_at, watch_id, fence);
REVOKE ALL ON sigil_cloud.wallet_snapshot_revisions, sigil_cloud.delegate_change_outbox FROM PUBLIC;
GRANT SELECT, INSERT ON sigil_cloud.wallet_snapshot_revisions, sigil_cloud.delegate_change_outbox TO sigil_cloud_worker;

CREATE FUNCTION sigil_cloud.ordinary_delegate_inventory(projection jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(delegate - 'balanceRaw' - 'spendableRaw' ORDER BY rank), '[]'::jsonb)
  FROM jsonb_array_elements(projection->'delegates') WITH ORDINALITY AS entries(delegate, rank);
$$;
REVOKE ALL ON FUNCTION sigil_cloud.ordinary_delegate_inventory(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sigil_cloud.ordinary_delegate_inventory(jsonb) TO sigil_cloud_worker;

COMMIT;
