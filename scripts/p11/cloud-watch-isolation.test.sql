INSERT INTO sigil_cloud.accounts (id, oidc_issuer, oidc_subject)
VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'https://issuer.example.test', 'synthetic-a'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'https://issuer.example.test', 'synthetic-b');

SET ROLE sigil_cloud_app;
DO $$
BEGIN
  IF (SELECT count(*) FROM sigil_cloud.watches) <> 0 THEN
    RAISE EXCEPTION 'unbound application role read watches';
  END IF;
  IF (SELECT count(*) FROM sigil_cloud.accounts) <> 0 THEN
    RAISE EXCEPTION 'unbound application role read accounts';
  END IF;
  UPDATE sigil_cloud.accounts SET watch_order = 'label';
  IF FOUND THEN RAISE EXCEPTION 'unbound application role wrote preferences'; END IF;
END $$;

BEGIN;
SELECT set_config('sigil_cloud.account_id', 'aaaaaaaa-0000-4000-8000-000000000001', true);
INSERT INTO sigil_cloud.watches (id, account_id, chain, address, label, consent_version)
VALUES ('aaaaaaaa-1111-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'eip155:1',
  '0x0000000000000000000000000000000000000001', 'A private label', 'staging-v1');
DO $$
BEGIN
  BEGIN
    INSERT INTO sigil_cloud.watches (account_id, chain, address, label, consent_version)
    VALUES ('bbbbbbbb-0000-4000-8000-000000000002', 'eip155:1',
      '0x0000000000000000000000000000000000000001', 'Forbidden', 'staging-v1');
    RAISE EXCEPTION 'cross-account insert was permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO sigil_cloud.watches (account_id, chain, address, label)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000001', 'eip155:1',
      '0x0000000000000000000000000000000000000002', 'No consent');
    RAISE EXCEPTION 'insert without consent version was permitted';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO sigil_cloud.watches (account_id, chain, address, label, consent_version)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000001', 'eip155:1',
      '0x0000000000000000000000000000000000000001', 'Duplicate', 'staging-v1');
    RAISE EXCEPTION 'duplicate watch was permitted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    PERFORM oidc_subject FROM sigil_cloud.accounts;
    RAISE EXCEPTION 'app role could read identity subject';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE sigil_cloud.accounts SET watch_order = 'label' WHERE id = 'bbbbbbbb-0000-4000-8000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'app role wrote a foreign preference'; END IF;
  BEGIN
    INSERT INTO sigil_cloud.watch_removals (watch_id, account_id)
    VALUES ('aaaaaaaa-1111-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'app role wrote a foreign recovery marker';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM watch_id FROM sigil_cloud.watch_removals;
    RAISE EXCEPTION 'app role read recovery markers';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE sigil_cloud.accounts SET oidc_subject = 'changed';
    RAISE EXCEPTION 'preference write grant allowed identity editing';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE sigil_cloud.accounts SET watch_order = 'unsupported';
    RAISE EXCEPTION 'unsupported preference was persisted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE sigil_cloud.watches SET account_id = 'bbbbbbbb-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'app role could reassign a watch';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
COMMIT;

DO $$
BEGIN
  IF (SELECT count(*) FROM sigil_cloud.watches) <> 0 THEN
    RAISE EXCEPTION 'tenant binding survived the transaction';
  END IF;
END $$;

BEGIN;
SELECT set_config('sigil_cloud.account_id', 'bbbbbbbb-0000-4000-8000-000000000002', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sigil_cloud.watches WHERE id = 'aaaaaaaa-1111-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'foreign watch was visible';
  END IF;
  UPDATE sigil_cloud.watches SET label = 'Wrong account' WHERE id = 'aaaaaaaa-1111-4000-8000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'foreign label was writable'; END IF;
  DELETE FROM sigil_cloud.watches WHERE id = 'aaaaaaaa-1111-4000-8000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'foreign watch was deletable'; END IF;
END $$;
INSERT INTO sigil_cloud.watches (account_id, chain, address, label, consent_version)
VALUES ('bbbbbbbb-0000-4000-8000-000000000002', 'eip155:1',
  '0x0000000000000000000000000000000000000001', 'B private label', 'staging-v1');
DO $$
BEGIN
  IF (SELECT array_agg(label) FROM sigil_cloud.watches) IS DISTINCT FROM ARRAY['B private label']::text[] THEN
    RAISE EXCEPTION 'same public address shared private labels';
  END IF;
  BEGIN
    UPDATE sigil_cloud.watches SET consent_version = 'changed';
    RAISE EXCEPTION 'consent metadata was rewritable';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
COMMIT;

RESET ROLE;
DELETE FROM sigil_cloud.accounts WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
DO $$
BEGIN
  IF (SELECT array_agg(label) FROM sigil_cloud.watches) IS DISTINCT FROM ARRAY['B private label']::text[] THEN
    RAISE EXCEPTION 'account removal did not erase only its own watches';
  END IF;
END $$;
