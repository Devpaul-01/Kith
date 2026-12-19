-- tests/sql/006_ledger_container_open.sql
-- Real-Postgres test for migrations/006_ledger_container_open_guard.sql.
--   psql -v ON_ERROR_STOP=1 -d <scratch_db> -f tests/sql/006_ledger_container_open.sql
-- Runs in a transaction that is rolled back.
BEGIN;

CREATE TEMP TABLE _ids (k text PRIMARY KEY, v uuid);

DO $$
DECLARE
  u uuid := gen_random_uuid(); ws uuid := gen_random_uuid(); m uuid := gen_random_uuid();
  c_open uuid := gen_random_uuid(); c_done uuid := gen_random_uuid(); c_del uuid := gen_random_uuid(); c_nomoney uuid := gen_random_uuid();
BEGIN
  INSERT INTO users (id, email) VALUES (u, 'led-' || u || '@test.invalid');
  INSERT INTO workspaces (id, name, base_currency, created_by) VALUES (ws, 'W', 'USD', u);
  INSERT INTO workspace_members (id, workspace_id, role, display_name) VALUES (m, ws, 'admin', 'Admin');
  INSERT INTO containers (id, workspace_id, name, container_type, created_by, enable_money, status) VALUES
    (c_open,    ws, 'open',    'event', m, true,  'active'),
    (c_done,    ws, 'done',    'event', m, true,  'completed'),
    (c_nomoney, ws, 'nomoney', 'event', m, false, 'active');
  INSERT INTO containers (id, workspace_id, name, container_type, created_by, enable_money, status, deleted_at)
    VALUES (c_del, ws, 'deleted', 'event', m, true, 'active', now());
  INSERT INTO _ids VALUES ('ws', ws), ('m', m), ('open', c_open), ('done', c_done), ('del', c_del), ('nomoney', c_nomoney);
END $$;

-- helper: try to insert an entry, return the SQLSTATE or 'ok'
CREATE FUNCTION pg_temp.try_entry(p_container uuid, p_type text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ledger_entries (workspace_id, container_id, entry_type, contributor_id, original_amount, original_currency, base_amount, status, recorded_by)
  VALUES ((SELECT v FROM _ids WHERE k='ws'), p_container, p_type, (SELECT v FROM _ids WHERE k='m'), 10, 'USD', 10, 'confirmed', (SELECT v FROM _ids WHERE k='m'));
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $$;

DO $$
DECLARE r text;
BEGIN
  -- allowed
  IF pg_temp.try_entry((SELECT v FROM _ids WHERE k='open'), 'contribution') <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: contribution on an active money container was rejected'; END IF;
  IF pg_temp.try_entry((SELECT v FROM _ids WHERE k='open'), 'expense')      <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: expense on an active money container was rejected'; END IF;
  -- system / settlement types are not blocked on a closed container
  IF pg_temp.try_entry((SELECT v FROM _ids WHERE k='done'), 'correction')   <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: correction on a completed container was rejected'; END IF;
  IF pg_temp.try_entry((SELECT v FROM _ids WHERE k='done'), 'reversal')     <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: reversal on a completed container was rejected'; END IF;

  -- rejected with KT409
  FOREACH r IN ARRAY ARRAY['done','del','nomoney'] LOOP
    IF pg_temp.try_entry((SELECT v FROM _ids WHERE k=r), 'contribution') <> 'KT409' THEN
      RAISE EXCEPTION 'ASSERTION FAILED: contribution on % container was not rejected', r;
    END IF;
    IF pg_temp.try_entry((SELECT v FROM _ids WHERE k=r), 'expense') <> 'KT409' THEN
      RAISE EXCEPTION 'ASSERTION FAILED: expense on % container was not rejected', r;
    END IF;
  END LOOP;
  RAISE NOTICE 'ok: all EP-11 container states behave as specified';
END $$;

ROLLBACK;
