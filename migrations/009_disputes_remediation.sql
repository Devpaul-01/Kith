-- ═══════════════════════════════════════════════════════════════════════════
-- 009 — Disputes audit remediation (F02, F03, F08, F09, F12)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- APPLY THIS BEFORE DEPLOYING THE BACKEND THAT SHIPS WITH IT. The new backend
-- calls add_dispute_note_atomic and reads disputes.outcome. The old backend keeps
-- working after this runs (same RPC names and signatures), with one intended
-- difference: its read-modify-write note update can no longer silently overwrite
-- another note; it now errors instead.
--
-- Idempotent, transactional and additive. No existing row is rewritten:
--   * disputes resolved before this migration keep outcome = NULL (unknown);
--   * notes stored before it keep their shape (ids are derived at read time);
--   * legacy open disputes can still be discussed and resolved, whatever their
--     stored reason or note count, because the new text/size rules are enforced
--     on creation and on change only, not on rows that already exist.
--
-- Manual rollback (only if the backend is rolled back too):
--   DROP TRIGGER IF EXISTS trg_disputes_integrity_insert ON public.disputes;
--   DROP TRIGGER IF EXISTS trg_disputes_integrity_change ON public.disputes;
--   DROP FUNCTION IF EXISTS public.enforce_dispute_integrity();
--   DROP FUNCTION IF EXISTS public.add_dispute_note_atomic(uuid, uuid, uuid, text);
--   -- re-create resolve_dispute_with_outcome_atomic and raise_dispute_atomic from
--   -- the previous revision of migrations/001_schema.sql, THEN:
--   ALTER TABLE public.disputes DROP COLUMN IF EXISTS outcome;  -- loses recorded outcomes
--   DROP INDEX IF EXISTS public.idx_disputes_raised_by;
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── F03: record the decision ───────────────────────────────────────────────
ALTER TABLE public.disputes ADD COLUMN IF NOT EXISTS outcome text;

ALTER TABLE public.disputes DROP CONSTRAINT IF EXISTS disputes_outcome_check;
ALTER TABLE public.disputes ADD CONSTRAINT disputes_outcome_check
  CHECK (outcome IS NULL OR outcome IN ('payment_valid', 'payment_invalid'));

ALTER TABLE public.disputes DROP CONSTRAINT IF EXISTS disputes_open_no_outcome_check;
ALTER TABLE public.disputes ADD CONSTRAINT disputes_open_no_outcome_check
  CHECK (status <> 'open' OR outcome IS NULL);

-- Supports "my disputes" (raised_by within a workspace, newest first).
CREATE INDEX IF NOT EXISTS idx_disputes_raised_by
  ON public.disputes USING btree (workspace_id, raised_by, raised_at DESC);

-- ── F12: disputes are a record, not a scratchpad ───────────────────────────
CREATE OR REPLACE FUNCTION public.enforce_dispute_integrity() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path = public, pg_temp
    AS $$
DECLARE
  v_old_count int;
  v_new_count int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DISPUTE_IMMUTABLE: disputes are permanent records and cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.outcome IS NOT NULL OR NEW.resolution_note IS NOT NULL
       OR NEW.resolved_by IS NOT NULL OR NEW.resolved_at IS NOT NULL OR NEW.notes <> '[]'::jsonb THEN
      RAISE EXCEPTION 'DISPUTE_MUST_START_OPEN';
    END IF;
    IF length(btrim(NEW.reason, E' \t\r\n')) < 5 THEN
      RAISE EXCEPTION 'DISPUTE_REASON_TOO_SHORT';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.ledger_entries e
                    WHERE e.id = NEW.ledger_entry_id AND e.workspace_id = NEW.workspace_id)
       OR NOT EXISTS (SELECT 1 FROM public.workspace_members m
                       WHERE m.id = NEW.raised_by AND m.workspace_id = NEW.workspace_id) THEN
      RAISE EXCEPTION 'DISPUTE_WORKSPACE_MISMATCH';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF OLD.status <> 'open' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'DISPUTE_IMMUTABLE: a resolved dispute cannot be changed';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.workspace_id, NEW.ledger_entry_id, NEW.raised_by, NEW.reason, NEW.raised_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.workspace_id, OLD.ledger_entry_id, OLD.raised_by, OLD.reason, OLD.raised_at) THEN
    RAISE EXCEPTION 'DISPUTE_IMMUTABLE: who raised a dispute, about what and why cannot be changed';
  END IF;

  -- The conversation is append-only.
  IF NEW.notes IS DISTINCT FROM OLD.notes THEN
    IF NEW.status <> 'open' OR jsonb_typeof(NEW.notes) <> 'array' THEN
      RAISE EXCEPTION 'DISPUTE_IMMUTABLE: notes can only be appended while a dispute is open';
    END IF;
    v_old_count := jsonb_array_length(OLD.notes);
    v_new_count := jsonb_array_length(NEW.notes);
    IF v_new_count < v_old_count OR (
         SELECT COALESCE(jsonb_agg(n.value ORDER BY n.ordinality), '[]'::jsonb)
           FROM jsonb_array_elements(NEW.notes) WITH ORDINALITY AS n
          WHERE n.ordinality <= v_old_count
       ) <> OLD.notes THEN
      RAISE EXCEPTION 'DISPUTE_IMMUTABLE: existing notes cannot be edited or removed';
    END IF;
    IF v_new_count > v_old_count AND v_new_count > 200 THEN
      RAISE EXCEPTION 'NOTE_LIMIT_REACHED';
    END IF;
  END IF;

  IF NEW.status = 'open' THEN
    IF ROW(NEW.outcome, NEW.resolution_note, NEW.resolved_by, NEW.resolved_at)
       IS DISTINCT FROM ROW(OLD.outcome, OLD.resolution_note, OLD.resolved_by, OLD.resolved_at) THEN
      RAISE EXCEPTION 'DISPUTE_IMMUTABLE: resolution fields are set only when a dispute is resolved';
    END IF;
    RETURN NEW;
  END IF;

  -- open -> resolved: the decision must be complete.
  IF NEW.outcome IS NULL THEN
    RAISE EXCEPTION 'DISPUTE_OUTCOME_REQUIRED';
  END IF;
  IF NEW.resolved_by IS NULL OR NEW.resolved_at IS NULL
     OR NEW.resolution_note IS NULL OR length(btrim(NEW.resolution_note, E' \t\r\n')) < 10 THEN
    RAISE EXCEPTION 'DISPUTE_RESOLUTION_INCOMPLETE';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_disputes_integrity_insert ON public.disputes;
CREATE TRIGGER trg_disputes_integrity_insert BEFORE INSERT ON public.disputes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_dispute_integrity();

DROP TRIGGER IF EXISTS trg_disputes_integrity_change ON public.disputes;
CREATE TRIGGER trg_disputes_integrity_change BEFORE UPDATE OR DELETE ON public.disputes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_dispute_integrity();

-- ── Raise: confirmed entries only (the rule the service already applies) ───
CREATE OR REPLACE FUNCTION public.raise_dispute_atomic(p_workspace_id uuid, p_ledger_entry_id uuid, p_raised_by uuid, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
DECLARE
  v_entry   public.ledger_entries;
  v_dispute public.disputes;
BEGIN
  SELECT * INTO v_entry FROM public.ledger_entries
   WHERE id = p_ledger_entry_id AND workspace_id = p_workspace_id
     FOR UPDATE;

  IF v_entry.id IS NULL THEN RAISE EXCEPTION 'ENTRY_NOT_FOUND'; END IF;
  IF v_entry.status <> 'confirmed' THEN RAISE EXCEPTION 'ENTRY_NOT_DISPUTABLE'; END IF;
  IF EXISTS (SELECT 1 FROM public.disputes WHERE ledger_entry_id = p_ledger_entry_id AND status = 'open') THEN
    RAISE EXCEPTION 'DISPUTE_ALREADY_OPEN';
  END IF;

  INSERT INTO public.disputes (workspace_id, ledger_entry_id, raised_by, reason, status)
  VALUES (p_workspace_id, p_ledger_entry_id, p_raised_by, p_reason, 'open')
  RETURNING * INTO v_dispute;

  UPDATE public.ledger_entries SET status = 'disputed' WHERE id = p_ledger_entry_id;

  RETURN to_jsonb(v_dispute);
END;
$$;

-- ── F02 / F09: one locked, atomic note append ──────────────────────────────
CREATE OR REPLACE FUNCTION public.add_dispute_note_atomic(p_workspace_id uuid, p_dispute_id uuid, p_author_id uuid, p_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
DECLARE
  v_dispute public.disputes;
  v_role    text;
  v_note    text := btrim(p_note, E' \t\r\n');
BEGIN
  IF v_note IS NULL OR length(v_note) < 1 OR length(v_note) > 1000 THEN
    RAISE EXCEPTION 'INVALID_NOTE';
  END IF;

  -- The row lock serialises concurrent notes with each other and with resolution.
  SELECT * INTO v_dispute FROM public.disputes
   WHERE id = p_dispute_id AND workspace_id = p_workspace_id
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DISPUTE_NOT_FOUND'; END IF;

  SELECT role INTO v_role FROM public.workspace_members
   WHERE id = p_author_id AND workspace_id = p_workspace_id AND is_active AND deleted_at IS NULL;
  IF v_role IS NULL OR (v_role <> 'admin' AND v_dispute.raised_by <> p_author_id) THEN
    RAISE EXCEPTION 'NOT_A_PARTICIPANT';
  END IF;

  IF v_dispute.status <> 'open' THEN RAISE EXCEPTION 'DISPUTE_NOT_OPEN'; END IF;
  IF jsonb_array_length(v_dispute.notes) >= 200 THEN RAISE EXCEPTION 'NOTE_LIMIT_REACHED'; END IF;

  UPDATE public.disputes
     SET notes = notes || jsonb_build_array(jsonb_build_object(
           'id', gen_random_uuid(), 'author_id', p_author_id, 'note', v_note, 'added_at', clock_timestamp()))
   WHERE id = p_dispute_id
  RETURNING * INTO v_dispute;

  RETURN to_jsonb(v_dispute);
END;
$$;

-- ── F03: resolve records the outcome, in one transaction with the ledger ───
-- Self-contained (it no longer delegates to resolve_dispute_atomic, which cannot
-- record an outcome). p_resolved_at is kept for signature compatibility; the
-- stored time is taken from the database clock after the row lock, so it can
-- never precede a note that was accepted before the resolution.
CREATE OR REPLACE FUNCTION public.resolve_dispute_with_outcome_atomic(
  p_dispute_id      uuid,
  p_resolution_note text,
  p_resolved_by     uuid,
  p_resolved_at     timestamptz,
  p_outcome         text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_dispute     public.disputes;
  v_entry       public.ledger_entries;
  v_effective   numeric(15,2);
  v_resolved_at timestamptz;
  v_reversal_id uuid;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('payment_valid', 'payment_invalid') THEN
    RAISE EXCEPTION 'INVALID_OUTCOME';
  END IF;

  -- Lock the dispute, then its entry, so two admins cannot resolve (and reverse) twice.
  SELECT * INTO v_dispute FROM public.disputes WHERE id = p_dispute_id FOR UPDATE;
  IF NOT FOUND OR v_dispute.status <> 'open' THEN
    RAISE EXCEPTION 'DISPUTE_NOT_OPEN';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.workspace_members m
                  WHERE m.id = p_resolved_by AND m.workspace_id = v_dispute.workspace_id
                    AND m.role = 'admin' AND m.is_active AND m.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'RESOLVER_NOT_ADMIN';
  END IF;

  SELECT * INTO v_entry FROM public.ledger_entries WHERE id = v_dispute.ledger_entry_id FOR UPDATE;
  v_resolved_at := clock_timestamp();

  UPDATE public.disputes
     SET status          = 'resolved',
         outcome         = p_outcome,
         resolution_note = p_resolution_note,
         resolved_by     = p_resolved_by,
         resolved_at     = v_resolved_at
   WHERE id = p_dispute_id
  RETURNING * INTO v_dispute;

  UPDATE public.ledger_entries SET status = 'resolved'
   WHERE id = v_entry.id AND status = 'disputed';

  IF p_outcome = 'payment_invalid' THEN
    SELECT v_entry.base_amount + COALESCE(SUM(c.base_amount), 0)
      INTO v_effective
      FROM public.ledger_entries c
     WHERE c.corrects_entry_id = v_entry.id
       AND c.status IN ('confirmed', 'resolved');

    IF v_effective <> 0 THEN
      INSERT INTO public.ledger_entries (
        workspace_id, container_id, cycle_id, entry_type, contributor_id,
        original_amount, original_currency, base_amount,
        note, status, recorded_by, corrects_entry_id, confirmed_at, confirmed_by
      ) VALUES (
        v_entry.workspace_id, v_entry.container_id, v_entry.cycle_id,
        CASE WHEN v_entry.entry_type = 'expense' THEN 'expense' ELSE 'reversal' END,
        v_entry.contributor_id,
        -v_effective, v_entry.original_currency, -v_effective,
        'Reversed after dispute: ' || left(p_resolution_note, 400),
        'confirmed', p_resolved_by, v_entry.id, v_resolved_at, p_resolved_by
      )
      RETURNING id INTO v_reversal_id;
    END IF;
  END IF;

  RETURN to_jsonb(v_dispute) || jsonb_build_object('reversal_entry_id', v_reversal_id);
END;
$$;

-- Only the backend's service_role may call these (mirrors SEC-001 in 001).
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) = 3 THEN
    REVOKE ALL ON FUNCTION public.add_dispute_note_atomic(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION public.raise_dispute_atomic(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION public.resolve_dispute_with_outcome_atomic(uuid, text, uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION public.enforce_dispute_integrity() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.add_dispute_note_atomic(uuid, uuid, uuid, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.raise_dispute_atomic(uuid, uuid, uuid, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.resolve_dispute_with_outcome_atomic(uuid, text, uuid, timestamptz, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.enforce_dispute_integrity() TO service_role;
  END IF;
END $$;

-- PostgREST caches the schema; tell it to pick up the new function and column.
NOTIFY pgrst, 'reload schema';

COMMIT;
