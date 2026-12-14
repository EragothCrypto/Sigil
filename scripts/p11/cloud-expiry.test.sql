BEGIN;

INSERT INTO sigil_cloud.accounts (id, oidc_issuer, oidc_subject)
VALUES ('eeeeeeee-0000-4000-8000-000000000001', 'https://expiry.example.test', 'synthetic');

INSERT INTO sigil_cloud.sessions (digest, account_id, authenticated_at, issued_at, expires_at)
SELECT digest, 'eeeeeeee-0000-4000-8000-000000000001', expiry - INTERVAL '8 hours', expiry - INTERVAL '8 hours', expiry
FROM (VALUES (repeat('a',43), CURRENT_TIMESTAMP - INTERVAL '1 second'),
             (repeat('b',43), CURRENT_TIMESTAMP),
             (repeat('c',43), CURRENT_TIMESTAMP + INTERVAL '1 hour')) AS fixture(digest, expiry);

INSERT INTO sigil_cloud.oidc_attempts (digest, state, nonce, verifier, expires_at)
SELECT digest, repeat('x',43), repeat('y',43), repeat('z',43), expiry
FROM (VALUES (repeat('d',43), CURRENT_TIMESTAMP - INTERVAL '1 second'),
             (repeat('e',43), CURRENT_TIMESTAMP),
             (repeat('f',43), CURRENT_TIMESTAMP + INTERVAL '1 hour')) AS fixture(digest, expiry);

INSERT INTO sigil_cloud.sessions (digest, account_id, authenticated_at, issued_at, expires_at)
SELECT lpad(n::text, 43, '0'), 'eeeeeeee-0000-4000-8000-000000000001',
       CURRENT_TIMESTAMP - INTERVAL '9 hours', CURRENT_TIMESTAMP - INTERVAL '9 hours', CURRENT_TIMESTAMP - INTERVAL '1 hour'
FROM generate_series(1,499) AS n;

INSERT INTO sigil_cloud.oidc_attempts (digest, state, nonce, verifier, expires_at)
SELECT lpad(n::text, 43, '0'), repeat('x',43), repeat('y',43), repeat('z',43), CURRENT_TIMESTAMP - INTERVAL '1 hour'
FROM generate_series(1,499) AS n;

SET LOCAL ROLE sigil_cloud_cleanup;
DO $$
BEGIN
  IF (SELECT count(digest) FROM sigil_cloud.sessions) <> 501 OR
     (SELECT count(digest) FROM sigil_cloud.oidc_attempts) <> 501 THEN
    RAISE EXCEPTION 'cleanup role may see only expired records';
  END IF;
  IF has_column_privilege(current_user, 'sigil_cloud.sessions', 'account_id', 'SELECT') OR
     has_column_privilege(current_user, 'sigil_cloud.oidc_attempts', 'verifier', 'SELECT') OR
     has_any_column_privilege(current_user, 'sigil_cloud.accounts', 'SELECT') OR
     has_table_privilege(current_user, 'sigil_cloud.watches', 'DELETE') OR
     has_table_privilege(current_user, 'sigil_cloud.account_erasures', 'DELETE') THEN
    RAISE EXCEPTION 'overprivileged expiry role';
  END IF;
  DELETE FROM sigil_cloud.sessions WHERE digest = repeat('c',43);
  IF FOUND THEN RAISE EXCEPTION 'active session was deleted'; END IF;
  DELETE FROM sigil_cloud.oidc_attempts WHERE digest = repeat('f',43);
  IF FOUND THEN RAISE EXCEPTION 'active attempt was deleted'; END IF;
END $$;

-- RUN CLEANUP BATCH
-- RUN CLEANUP BATCH
-- RUN CLEANUP BATCH

RESET ROLE;
DO $$
BEGIN
  IF (SELECT array_agg(digest) FROM sigil_cloud.sessions) IS DISTINCT FROM ARRAY[repeat('c',43)] OR
     (SELECT array_agg(digest) FROM sigil_cloud.oidc_attempts) IS DISTINCT FROM ARRAY[repeat('f',43)] THEN
    RAISE EXCEPTION 'expiry batch did not preserve exactly the active records';
  END IF;
END $$;
ROLLBACK;
