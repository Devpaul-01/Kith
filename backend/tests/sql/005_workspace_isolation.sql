-- tests/sql/005_workspace_isolation.sql
--
-- Real-Postgres test for migrations/005_container_workspace_isolation.sql.
-- Run against a scratch database that already has migrations 001-005 applied:
--   psql -v ON_ERROR_STOP=1 -d <scratch_db> -f tests/sql/005_workspace_isolation.sql
-- Everything runs inside a transaction that is rolled back, so it leaves no data.
-- Exits non-zero (ON_ERROR_STOP) if any assertion fails.

BEGIN;

CREATE TEMP TABLE _ids (k text PRIMARY KEY, v uuid);

-- two independent families
DO $$
DECLARE
  ws_a uuid := gen_random_uuid();  ws_b uuid := gen_random_uuid();
  m_a  uuid := gen_random_uuid();  m_b  uuid := gen_random_uuid();  m_a2 uuid := gen_random_uuid();
  c_a  uuid := gen_random_uuid();
  u    uuid := gen_random_uuid();
BEGIN
  INSERT INTO users (id, email) VALUES (u, 'iso-test-' || u || '@test.invalid');
  INSERT INTO workspaces (id, name, base_currency, created_by) VALUES (ws_a, 'Family A', 'USD', u), (ws_b, 'Family B', 'USD', u);
  INSERT INTO workspace_members (id, workspace_id, role, display_name) VALUES
    (m_a,  ws_a, 'admin',  'Admin A'),
    (m_a2, ws_a, 'member', 'Member A2'),
    (m_b,  ws_b, 'member', 'Victim B');
  INSERT INTO containers (id, workspace_id, name, container_type, created_by) VALUES (c_a, ws_a, 'A event', 'event', m_a);
  INSERT INTO _ids VALUES ('ws_a', ws_a), ('m_a', m_a), ('m_a2', m_a2), ('m_b', m_b), ('c_a', c_a);
END $$;

-- 1. same-workspace participant is accepted
INSERT INTO container_participants (container_id, workspace_member_id)
SELECT (SELECT v FROM _ids WHERE k='c_a'), (SELECT v FROM _ids WHERE k='m_a2');

-- 2. EP-01: a member of ANOTHER workspace is rejected by the database
DO $$
BEGIN
  INSERT INTO container_participants (container_id, workspace_member_id)
  SELECT (SELECT v FROM _ids WHERE k='c_a'), (SELECT v FROM _ids WHERE k='m_b');
  RAISE EXCEPTION 'ASSERTION FAILED: cross-workspace participant was accepted';
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'ok: cross-workspace participant rejected';
END $$;

-- 3. moving an existing participant row onto a foreign member is also rejected
DO $$
BEGIN
  UPDATE container_participants SET workspace_member_id = (SELECT v FROM _ids WHERE k='m_b')
  WHERE container_id = (SELECT v FROM _ids WHERE k='c_a');
  RAISE EXCEPTION 'ASSERTION FAILED: participant re-pointed at a foreign member';
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'ok: re-pointing a participant at a foreign member rejected';
END $$;

-- 4. EP-03: override for a same-workspace member is accepted, pause_pool (no member) is accepted
INSERT INTO pool_cycle_overrides (container_id, cycle_start, override_type, member_id, created_by)
SELECT (SELECT v FROM _ids WHERE k='c_a'), '2026-01-01', 'skip_member', (SELECT v FROM _ids WHERE k='m_a2'), (SELECT v FROM _ids WHERE k='m_a');
INSERT INTO pool_cycle_overrides (container_id, cycle_start, override_type, created_by)
SELECT (SELECT v FROM _ids WHERE k='c_a'), '2026-02-01', 'pause_pool', (SELECT v FROM _ids WHERE k='m_a');

-- 5. EP-03: override naming a foreign member is rejected
DO $$
BEGIN
  INSERT INTO pool_cycle_overrides (container_id, cycle_start, override_type, member_id, created_by)
  SELECT (SELECT v FROM _ids WHERE k='c_a'), '2026-03-01', 'skip_member', (SELECT v FROM _ids WHERE k='m_b'), (SELECT v FROM _ids WHERE k='m_a');
  RAISE EXCEPTION 'ASSERTION FAILED: cross-workspace override member was accepted';
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'ok: cross-workspace override member rejected';
END $$;

ROLLBACK;
