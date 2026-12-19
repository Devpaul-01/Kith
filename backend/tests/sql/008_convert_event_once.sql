-- tests/sql/008_convert_event_once.sql
-- Real-Postgres test for migrations/008_convert_event_once.sql (audit EP-15).
--   psql -v ON_ERROR_STOP=1 -d <scratch_db> -f tests/sql/008_convert_event_once.sql
BEGIN;
CREATE TEMP TABLE _ids (k text PRIMARY KEY, v uuid);
DO $$
DECLARE u uuid := gen_random_uuid(); ws uuid := gen_random_uuid(); m uuid := gen_random_uuid(); ev uuid := gen_random_uuid();
BEGIN
  INSERT INTO users (id, email) VALUES (u, 'cv-' || u || '@test.invalid');
  INSERT INTO workspaces (id, name, base_currency, created_by) VALUES (ws, 'W', 'USD', u);
  INSERT INTO workspace_members (id, workspace_id, role, display_name) VALUES (m, ws, 'admin', 'Admin');
  INSERT INTO containers (id, workspace_id, name, container_type, created_by, status) VALUES (ev, ws, 'ev', 'event', m, 'active');
  INSERT INTO container_participants (container_id, workspace_member_id) VALUES (ev, m);
  INSERT INTO _ids VALUES ('ws', ws), ('m', m), ('ev', ev);
END $$;

CREATE FUNCTION pg_temp.convert() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM convert_event_to_recurring_atomic((SELECT v FROM _ids WHERE k='ev'), (SELECT v FROM _ids WHERE k='ws'),
    'pool', 'monthly', NULL, '2026-01-01', NULL, true, (SELECT v FROM _ids WHERE k='m'));
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;

DO $$
DECLARE r text; n int;
BEGIN
  r := pg_temp.convert();
  IF r <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: first conversion failed: %', r; END IF;

  r := pg_temp.convert();
  IF r NOT LIKE '%already been converted%' THEN RAISE EXCEPTION 'ASSERTION FAILED: second conversion was not refused (%)', r; END IF;

  SELECT count(*) INTO n FROM containers WHERE converted_from_id = (SELECT v FROM _ids WHERE k='ev');
  IF n <> 1 THEN RAISE EXCEPTION 'ASSERTION FAILED: expected exactly 1 pool, found %', n; END IF;

  -- the unique index is a second line of defence (bypassing the RPC)
  BEGIN
    INSERT INTO containers (workspace_id, name, container_type, created_by, converted_from_id)
    VALUES ((SELECT v FROM _ids WHERE k='ws'), 'dup', 'recurring', (SELECT v FROM _ids WHERE k='m'), (SELECT v FROM _ids WHERE k='ev'));
    RAISE EXCEPTION 'ASSERTION FAILED: duplicate conversion row accepted by the table';
  EXCEPTION WHEN unique_violation THEN NULL; END;

  -- after deleting the mistaken pool, converting again is allowed
  UPDATE containers SET deleted_at = now() WHERE converted_from_id = (SELECT v FROM _ids WHERE k='ev');
  r := pg_temp.convert();
  IF r <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: re-conversion after deleting the pool refused: %', r; END IF;
  RAISE NOTICE 'ok: EP-15';
END $$;
ROLLBACK;
