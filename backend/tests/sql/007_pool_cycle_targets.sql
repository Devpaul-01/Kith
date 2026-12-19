-- tests/sql/007_pool_cycle_targets.sql
-- Real-Postgres test for migrations/007_pool_cycle_target_consistency.sql
-- (audit findings EP-05, EP-06, EP-07, EP-09).
--   psql -v ON_ERROR_STOP=1 -d <scratch_db> -f tests/sql/007_pool_cycle_targets.sql
-- Runs in a transaction that is rolled back.
BEGIN;

CREATE TEMP TABLE _ids (k text PRIMARY KEY, v uuid);

DO $$
DECLARE
  u uuid := gen_random_uuid(); ws uuid := gen_random_uuid();
  adm uuid := gen_random_uuid(); mem uuid := gen_random_uuid();
  c uuid := gen_random_uuid(); cp uuid := gen_random_uuid();
  cy_closed uuid := gen_random_uuid(); cy_open uuid := gen_random_uuid();
  cy_up1 uuid := gen_random_uuid(); cy_up2 uuid := gen_random_uuid();
BEGIN
  INSERT INTO users (id, email) VALUES (u, 'pool-' || u || '@test.invalid');
  INSERT INTO workspaces (id, name, base_currency, created_by) VALUES (ws, 'W', 'USD', u);
  INSERT INTO workspace_members (id, workspace_id, role, display_name) VALUES
    (adm, ws, 'admin', 'Admin'), (mem, ws, 'member', 'Member');
  INSERT INTO containers (id, workspace_id, name, container_type, created_by, enable_money, status)
    VALUES (c, ws, 'pool', 'recurring', adm, true, 'active');
  INSERT INTO container_participants (id, container_id, workspace_member_id, money_enabled)
    VALUES (cp, c, mem, true);
  INSERT INTO container_cycles (id, container_id, cycle_number, cycle_start, cycle_end, status) VALUES
    (cy_closed, c, 1, '2026-01-01', '2026-01-31', 'closed'),
    (cy_open,   c, 2, '2026-02-01', '2026-02-28', 'open'),
    (cy_up1,    c, 3, '2026-03-01', '2026-03-31', 'upcoming'),
    (cy_up2,    c, 4, '2026-04-01', '2026-04-30', 'upcoming');
  -- standing target 50 and a per-cycle target of 50 on every cycle (what generateCycles creates)
  INSERT INTO contributor_targets (container_participant_id, container_id, workspace_member_id, cycle_id, target_amount, target_currency, set_by)
    SELECT cp, c, mem, x, 50, 'USD', adm FROM unnest(ARRAY[NULL, cy_closed, cy_open, cy_up1, cy_up2]::uuid[]) x;
  INSERT INTO _ids VALUES ('ws', ws), ('adm', adm), ('mem', mem), ('c', c), ('cp', cp),
    ('closed', cy_closed), ('open', cy_open), ('up1', cy_up1), ('up2', cy_up2);
END $$;

CREATE FUNCTION pg_temp.id(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM _ids WHERE k = $1 $$;
CREATE FUNCTION pg_temp.cur(cycle uuid) RETURNS numeric LANGUAGE sql AS $$
  SELECT target_amount FROM contributor_targets
  WHERE container_participant_id = pg_temp.id('cp') AND cycle_id IS NOT DISTINCT FROM $1 AND is_current $$;
CREATE FUNCTION pg_temp.expect(label text, got numeric, want numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'ASSERTION FAILED: % expected %, got %', label, want, got; END IF;
END $$;
CREATE FUNCTION pg_temp.try_override(cycle text, typ text, amt numeric) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM apply_cycle_override_atomic(pg_temp.id('c'), pg_temp.id(cycle), typ, pg_temp.id('mem'), amt, 'USD', 'test', pg_temp.id('adm'));
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
END $$;

-- ── EP-07: a standing-target change reaches UPCOMING cycles only ───────────
DO $$
BEGIN
  PERFORM set_contributor_target_atomic(pg_temp.id('cp'), pg_temp.id('c'), pg_temp.id('mem'), 100, 'USD', NULL, pg_temp.id('adm'));
  PERFORM pg_temp.expect('standing target', pg_temp.cur(NULL), 100);
  PERFORM pg_temp.expect('upcoming cycle 1 follows the new standing target', pg_temp.cur(pg_temp.id('up1')), 100);
  PERFORM pg_temp.expect('upcoming cycle 2 follows the new standing target', pg_temp.cur(pg_temp.id('up2')), 100);
  PERFORM pg_temp.expect('open cycle keeps the amount members were billed', pg_temp.cur(pg_temp.id('open')), 50);
  PERFORM pg_temp.expect('closed cycle is history', pg_temp.cur(pg_temp.id('closed')), 50);
  -- history is kept, not overwritten
  PERFORM pg_temp.expect('superseded rows kept for cycle 1', (SELECT count(*) FROM contributor_targets
    WHERE container_participant_id = pg_temp.id('cp') AND cycle_id = pg_temp.id('up1'))::numeric, 2);
  -- repeating the same value must not churn rows
  PERFORM set_contributor_target_atomic(pg_temp.id('cp'), pg_temp.id('c'), pg_temp.id('mem'), 100, 'USD', NULL, pg_temp.id('adm'));
  PERFORM pg_temp.expect('no churn on identical resync', (SELECT count(*) FROM contributor_targets
    WHERE container_participant_id = pg_temp.id('cp') AND cycle_id = pg_temp.id('up1'))::numeric, 2);
  RAISE NOTICE 'ok: EP-07';
END $$;

-- ── EP-05: adjust_target changes the real cycle target ─────────────────────
DO $$
BEGIN
  IF pg_temp.try_override('up1', 'adjust_target', 25) <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: adjust_target rejected'; END IF;
  PERFORM pg_temp.expect('adjusted upcoming cycle', pg_temp.cur(pg_temp.id('up1')), 25);
  PERFORM pg_temp.expect('other cycles untouched by the adjustment', pg_temp.cur(pg_temp.id('up2')), 100);
  -- a later standing change must not undo the override
  PERFORM set_contributor_target_atomic(pg_temp.id('cp'), pg_temp.id('c'), pg_temp.id('mem'), 120, 'USD', NULL, pg_temp.id('adm'));
  PERFORM pg_temp.expect('override survives a standing change', pg_temp.cur(pg_temp.id('up1')), 25);
  PERFORM pg_temp.expect('non-overridden follows standing', pg_temp.cur(pg_temp.id('up2')), 120);
  -- the open cycle can be adjusted directly
  IF pg_temp.try_override('open', 'adjust_target', 70) <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: open-cycle adjust rejected'; END IF;
  PERFORM pg_temp.expect('adjusted open cycle', pg_temp.cur(pg_temp.id('open')), 70);
  -- closed cycles and bad amounts are refused
  IF pg_temp.try_override('closed', 'adjust_target', 10) <> 'KT422' THEN RAISE EXCEPTION 'ASSERTION FAILED: closed cycle override not refused'; END IF;
  IF pg_temp.try_override('up2', 'adjust_target', 0)     <> 'KT422' THEN RAISE EXCEPTION 'ASSERTION FAILED: zero target not refused'; END IF;
  RAISE NOTICE 'ok: EP-05';
END $$;

-- ── EP-06: skip_member removes the real target; a later adjust un-skips ────
DO $$
BEGIN
  IF pg_temp.try_override('up2', 'skip_member', NULL) <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: skip rejected'; END IF;
  PERFORM pg_temp.expect('skipped cycle has no current target', pg_temp.cur(pg_temp.id('up2')), NULL);
  -- a repeated skip is harmless
  IF pg_temp.try_override('up2', 'skip_member', NULL) <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: repeated skip rejected'; END IF;
  PERFORM pg_temp.expect('still skipped', pg_temp.cur(pg_temp.id('up2')), NULL);
  -- standing changes must not resurrect a skipped cycle
  PERFORM set_contributor_target_atomic(pg_temp.id('cp'), pg_temp.id('c'), pg_temp.id('mem'), 130, 'USD', NULL, pg_temp.id('adm'));
  PERFORM pg_temp.expect('skip survives a standing change', pg_temp.cur(pg_temp.id('up2')), NULL);
  -- latest override wins
  IF pg_temp.try_override('up2', 'adjust_target', 40) <> 'ok' THEN RAISE EXCEPTION 'ASSERTION FAILED: adjust after skip rejected'; END IF;
  PERFORM pg_temp.expect('adjust after skip un-skips', pg_temp.cur(pg_temp.id('up2')), 40);

  -- unknown member / cycle
  IF (SELECT pg_temp.try_override('up1', 'bogus', 1)) <> 'KT422' THEN RAISE EXCEPTION 'ASSERTION FAILED: unknown override type accepted'; END IF;

  -- skipping someone with payments already recorded in the cycle is refused
  INSERT INTO ledger_entries (workspace_id, container_id, cycle_id, entry_type, contributor_id, original_amount, original_currency, base_amount, status, recorded_by)
  VALUES (pg_temp.id('ws'), pg_temp.id('c'), pg_temp.id('open'), 'contribution', pg_temp.id('mem'), 10, 'USD', 10, 'pending', pg_temp.id('adm'));
  IF pg_temp.try_override('open', 'skip_member', NULL) <> 'KT409' THEN RAISE EXCEPTION 'ASSERTION FAILED: skip with a pending payment not refused'; END IF;
  PERFORM pg_temp.expect('refused skip leaves the target alone', pg_temp.cur(pg_temp.id('open')), 70);
  DELETE FROM ledger_entries WHERE cycle_id = pg_temp.id('open');

  -- pause_pool marks the cycle skipped
  PERFORM apply_cycle_override_atomic(pg_temp.id('c'), pg_temp.id('up1'), 'pause_pool', NULL, NULL, NULL, 'holiday', pg_temp.id('adm'));
  IF (SELECT status FROM container_cycles WHERE id = pg_temp.id('up1')) <> 'skipped' THEN RAISE EXCEPTION 'ASSERTION FAILED: pause_pool did not skip the cycle'; END IF;
  RAISE NOTICE 'ok: EP-06';
END $$;

-- ── EP-09: late confirmation releases carried-forward debt exactly once ────
DO $$
DECLARE
  v_cf uuid; v_entry uuid; v_to_target numeric;
BEGIN
  -- Cycle 1 closed with target 50 and a payment that was still pending; the lifecycle job
  -- carried 50 into the open cycle (target 70 -> 120).
  INSERT INTO cycle_carry_forwards (container_id, container_participant_id, workspace_member_id, from_cycle_id, to_cycle_id, amount, currency)
  VALUES (pg_temp.id('c'), pg_temp.id('cp'), pg_temp.id('mem'), pg_temp.id('closed'), pg_temp.id('open'), 50, 'USD')
  RETURNING id INTO v_cf;
  PERFORM resync_cycle_target(pg_temp.id('cp'), pg_temp.id('open'), pg_temp.id('adm'));
  PERFORM pg_temp.expect('carried debt is part of the next cycle target', pg_temp.cur(pg_temp.id('open')), 120);

  -- a pending payment changes nothing
  INSERT INTO ledger_entries (workspace_id, container_id, cycle_id, entry_type, contributor_id, original_amount, original_currency, base_amount, status, recorded_by)
  VALUES (pg_temp.id('ws'), pg_temp.id('c'), pg_temp.id('closed'), 'contribution', pg_temp.id('mem'), 20, 'USD', 20, 'pending', pg_temp.id('adm'))
  RETURNING id INTO v_entry;
  PERFORM pg_temp.expect('pending payment does not release debt', pg_temp.cur(pg_temp.id('open')), 120);

  -- partial confirmation releases exactly that part
  UPDATE ledger_entries SET status = 'confirmed' WHERE id = v_entry;
  PERFORM pg_temp.expect('partial payment releases 20', pg_temp.cur(pg_temp.id('open')), 100);
  PERFORM pg_temp.expect('released_amount tracked', (SELECT released_amount FROM cycle_carry_forwards WHERE id = v_cf), 20);

  -- idempotent: re-saving the same confirmed entry, or any no-op update, releases nothing more
  UPDATE ledger_entries SET status = 'confirmed' WHERE id = v_entry;
  UPDATE ledger_entries SET base_amount = base_amount WHERE id = v_entry;
  PERFORM pg_temp.expect('no double release', pg_temp.cur(pg_temp.id('open')), 100);

  -- the rest arrives: debt fully released, never negative, original carried amount preserved
  INSERT INTO ledger_entries (workspace_id, container_id, cycle_id, entry_type, contributor_id, original_amount, original_currency, base_amount, status, recorded_by)
  VALUES (pg_temp.id('ws'), pg_temp.id('c'), pg_temp.id('closed'), 'contribution', pg_temp.id('mem'), 30, 'USD', 30, 'confirmed', pg_temp.id('adm'));
  PERFORM pg_temp.expect('fully paid late: back to the base target', pg_temp.cur(pg_temp.id('open')), 70);
  PERFORM pg_temp.expect('released == carried', (SELECT released_amount FROM cycle_carry_forwards WHERE id = v_cf), 50);
  PERFORM pg_temp.expect('carried amount untouched', (SELECT amount FROM cycle_carry_forwards WHERE id = v_cf), 50);

  -- overpaying releases nothing beyond what was carried
  INSERT INTO ledger_entries (workspace_id, container_id, cycle_id, entry_type, contributor_id, original_amount, original_currency, base_amount, status, recorded_by)
  VALUES (pg_temp.id('ws'), pg_temp.id('c'), pg_temp.id('closed'), 'contribution', pg_temp.id('mem'), 500, 'USD', 500, 'confirmed', pg_temp.id('adm'));
  PERFORM pg_temp.expect('overpayment cannot push the target below base', pg_temp.cur(pg_temp.id('open')), 70);

  -- a later resync (e.g. override) keeps the released state
  PERFORM resync_cycle_target(pg_temp.id('cp'), pg_temp.id('open'), pg_temp.id('adm'));
  PERFORM pg_temp.expect('resync after release is stable', pg_temp.cur(pg_temp.id('open')), 70);
  RAISE NOTICE 'ok: EP-09';
END $$;

ROLLBACK;
