-- Only the disposable P11 verifier substitutes the authenticated fixture payload.
-- Never opens the database to application roles.
BEGIN;
SET LOCAL statement_timeout = '8s';

DO $$
BEGIN
  IF current_database() <> 'sigil_p11_restored' OR current_user <> 'postgres' OR EXISTS (
    SELECT 1 FROM unnest(ARRAY['sigil_cloud_app','sigil_cloud_session','sigil_cloud_identity','sigil_cloud_erase','sigil_cloud_cleanup']) AS role_name
    WHERE has_database_privilege(role_name, current_database(), 'CONNECT')
  ) THEN
    RAISE EXCEPTION 'P11 recovery must run against the closed isolated restore target';
  END IF;
END $$;

CREATE TEMP TABLE p11_recovery_payload (body jsonb NOT NULL CHECK (
  body -> 'version' = '1'::jsonb AND jsonb_typeof(body -> 'accounts') = 'array' AND jsonb_typeof(body -> 'watches') = 'array'
  AND body ?& ARRAY['version','accounts','watches']
)) ON COMMIT DROP;
INSERT INTO p11_recovery_payload VALUES (convert_from(decode('__P11_MANIFEST_BASE64__', 'base64'), 'UTF8')::jsonb);

CREATE TEMP TABLE p11_account_markers (account_id uuid PRIMARY KEY, erased_at timestamptz NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE p11_watch_markers (
  watch_id uuid, account_id uuid, removed_at timestamptz NOT NULL, PRIMARY KEY (watch_id, account_id)
) ON COMMIT DROP;
INSERT INTO p11_account_markers
SELECT marker.* FROM p11_recovery_payload p,
  jsonb_to_recordset(p.body -> 'accounts') AS marker(account_id uuid, erased_at timestamptz);
INSERT INTO p11_watch_markers
SELECT marker.* FROM p11_recovery_payload p,
  jsonb_to_recordset(p.body -> 'watches') AS marker(watch_id uuid, account_id uuid, removed_at timestamptz);

-- P11_RECOVERY_EXTENSION
DELETE FROM sigil_cloud.accounts a USING p11_account_markers m WHERE a.id = m.account_id;
DELETE FROM sigil_cloud.watches w USING p11_watch_markers m WHERE w.id = m.watch_id AND w.account_id = m.account_id;

-- Restored sessions and one-time login attempts must never authorize new requests.
DELETE FROM sigil_cloud.sessions;
DELETE FROM sigil_cloud.oidc_attempts;

INSERT INTO sigil_cloud.account_erasures AS ledger (account_id, erased_at)
SELECT account_id, erased_at FROM p11_account_markers
ON CONFLICT (account_id) DO UPDATE SET erased_at = least(ledger.erased_at, excluded.erased_at);
INSERT INTO sigil_cloud.watch_removals AS ledger (watch_id, account_id, removed_at)
SELECT watch_id, account_id, removed_at FROM p11_watch_markers
ON CONFLICT (watch_id, account_id) DO UPDATE SET removed_at = least(ledger.removed_at, excluded.removed_at);

COMMIT;
