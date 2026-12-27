-- tests/sql/009_disputes_remediation.sql
-- Real-Postgres assertions for migrations/009_disputes_remediation.sql, run on a
-- database that held 009_disputes_legacy_seed.sql rows BEFORE the migration.
--   psql -v ON_ERROR_STOP=1 -d <scratch_db> -f tests/sql/009_disputes_remediation.sql
BEGIN;

-- Expects `stmt` to fail with a message containing `needle`.
CREATE FUNCTION pg_temp.refused(stmt text, needle text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF position(needle IN SQLERRM) = 0 THEN
      RAISE EXCEPTION 'ASSERTION FAILED: expected % from [%], got %', needle, stmt, SQLERRM;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERTION FAILED: statement was accepted: %', stmt;
END $$;

DO $$
DECLARE
  n int;
  admin constant uuid := '10000000-0000-0000-0000-000000000003';
  ws    constant uuid := '10000000-0000-0000-0000-000000000002';
  d1    constant uuid := '10000000-0000-0000-0000-000000000201';
  d2    constant uuid := '10000000-0000-0000-0000-000000000202';
  d3    constant uuid := '10000000-0000-0000-0000-000000000203';
  d4    constant uuid := '10000000-0000-0000-0000-000000000204';
  r jsonb;
BEGIN
  -- The migration rewrote nothing.
  SELECT count(*) INTO n FROM _legacy_009_snapshot s JOIN disputes d USING (id)
   WHERE (to_jsonb(d) - 'outcome') <> to_jsonb(s) OR d.outcome IS NOT NULL;
  IF n <> 0 THEN RAISE EXCEPTION 'ASSERTION FAILED: % legacy rows changed by the migration', n; END IF;

  -- History of the resolved row is now frozen.
  PERFORM pg_temp.refused(format('UPDATE disputes SET outcome = %L WHERE id = %L', 'payment_valid', d4), 'DISPUTE_IMMUTABLE');
  PERFORM pg_temp.refused(format('DELETE FROM disputes WHERE id = %L', d4), 'DISPUTE_IMMUTABLE');

  -- A legacy open dispute with a blank reason can still be discussed and resolved.
  PERFORM add_dispute_note_atomic(ws, d1, admin, 'still discussable');
  r := resolve_dispute_with_outcome_atomic(d1, 'Checked against the statement', admin, now(), 'payment_valid');
  IF r->>'status' <> 'resolved' OR r->>'outcome' <> 'payment_valid' THEN
    RAISE EXCEPTION 'ASSERTION FAILED: legacy blank-reason dispute not resolved: %', r; END IF;

  -- One past the cap: no new notes, but it can still be resolved and keeps all 250.
  PERFORM pg_temp.refused(format('SELECT add_dispute_note_atomic(%L, %L, %L, %L)', ws, d2, admin, 'one more'), 'NOTE_LIMIT_REACHED');
  r := resolve_dispute_with_outcome_atomic(d2, 'Reversed by the bank', admin, now(), 'payment_invalid');
  IF jsonb_array_length(r->'notes') <> 250 OR r->>'reversal_entry_id' IS NULL THEN
    RAISE EXCEPTION 'ASSERTION FAILED: chatty dispute resolution: % notes, reversal %',
      jsonb_array_length(r->'notes'), r->>'reversal_entry_id'; END IF;
  SELECT base_amount INTO n FROM ledger_entries WHERE id = (r->>'reversal_entry_id')::uuid;
  IF n <> -100 THEN RAISE EXCEPTION 'ASSERTION FAILED: reversal amount %', n; END IF;

  -- The pre-009 lost-update write (overwriting the array) is now refused.
  PERFORM add_dispute_note_atomic(ws, d3, admin, 'first');
  PERFORM pg_temp.refused(format('UPDATE disputes SET notes = %L::jsonb WHERE id = %L',
    '[{"author_id":"x","note":"clobber"}]', d3), 'DISPUTE_IMMUTABLE');

  PERFORM pg_temp.refused(format('SELECT resolve_dispute_with_outcome_atomic(%L, %L, %L, now(), %L)',
    d3, 'long enough note', gen_random_uuid(), 'payment_valid'), 'RESOLVER_NOT_ADMIN');

  -- Grants: only service_role may execute the dispute functions (Supabase setups).
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) = 3 THEN
    SELECT count(*) INTO n FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('add_dispute_note_atomic', 'raise_dispute_atomic', 'resolve_dispute_with_outcome_atomic', 'enforce_dispute_integrity')
       AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'));
    IF n <> 0 THEN RAISE EXCEPTION 'ASSERTION FAILED: % dispute functions have wrong grants', n; END IF;
    RAISE NOTICE 'ok: grants';
  END IF;

  RAISE NOTICE 'ok: 009 disputes remediation';
END $$;
ROLLBACK;
