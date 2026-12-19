-- 007_pool_cycle_target_consistency.sql
--
-- Events & Pools audit findings EP-05, EP-06, EP-07 and EP-09.
--
-- Per-cycle targets (contributor_targets rows with a cycle_id) are what members are
-- actually billed against, but three admin actions only changed something ELSE:
--
--   EP-05/06  "Skip member" / "Adjust target" inserted a pool_cycle_overrides row that
--             nothing reads once a cycle's targets exist -> success toast, no effect.
--   EP-07     Changing a member's standing target left every already-generated future
--             cycle at the old amount.
--   EP-09     A payment that was still pending when a cycle closed was carried forward
--             as debt; confirming it afterwards left the member owing it twice.
--
-- All four are fixed in the database so each change is one transaction:
--
--   resync_cycle_target(participant, cycle, set_by)
--       Recomputes ONE cycle target = (standing target, or the latest member override)
--       + carried-in debt not yet released, and supersedes the current row if it differs
--       (history is kept: the old row is flagged is_current = false, never edited).
--   resync_upcoming_cycle_targets(participant, set_by)
--       The same for every UPCOMING cycle. Open and closed cycles are never touched by a
--       standing-target change (product decision recorded in REMEDIATION_PROGRESS.md).
--   set_contributor_target_atomic(...)         now also calls the above, same transaction.
--   apply_cycle_override_atomic(...)           records the override AND updates the target.
--   reconcile_carry_forward(cycle, member)     releases carried debt that a late-confirmed
--                                              payment has covered; idempotent, row-locked.
--   trigger on ledger_entries                  runs the reconcile on every path that makes
--                                              an entry count as paid.
--
-- Schema change: cycle_carry_forwards.released_amount (default 0). The original `amount`
-- stays untouched as the audit record of what was carried; amount - released_amount is
-- what is still owed.
--
-- Forward-only. Safe on existing data (additive column with a default; function
-- replacements keep their signatures). Idempotent.
-- Rollback: restore set_contributor_target_atomic from migration 001, then
--   DROP TRIGGER trg_ledger_reconcile_carry_forward ON public.ledger_entries;
--   DROP FUNCTION public.trg_reconcile_carry_forward(), public.reconcile_carry_forward(uuid, uuid),
--     public.apply_cycle_override_atomic(uuid, uuid, text, uuid, numeric, text, text, uuid),
--     public.resync_upcoming_cycle_targets(uuid, uuid), public.resync_cycle_target(uuid, uuid, uuid);
--   ALTER TABLE public.cycle_carry_forwards DROP COLUMN released_amount;
--
-- Error codes raised by apply_cycle_override_atomic (mapped to HTTP by the service):
--   KT404 not found   KT409 conflicts with existing money   KT422 rule violation

ALTER TABLE public.cycle_carry_forwards
  ADD COLUMN IF NOT EXISTS released_amount numeric(15,2) NOT NULL DEFAULT 0;

-- ── one cycle target ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.resync_cycle_target(p_participant uuid, p_cycle uuid, p_set_by uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cp       public.container_participants;
  v_cycle    public.container_cycles;
  v_standing public.contributor_targets;
  v_current  public.contributor_targets;
  v_ov       record;
  v_base     numeric;
  v_cur      text;
  v_carry    numeric;
  v_desired  numeric;
  v_new_id   uuid;
BEGIN
  SELECT * INTO v_cp FROM public.container_participants WHERE id = p_participant;
  IF NOT FOUND OR NOT v_cp.money_enabled THEN RETURN; END IF;

  SELECT * INTO v_cycle FROM public.container_cycles
  WHERE id = p_cycle AND container_id = v_cp.container_id;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT * INTO v_standing FROM public.contributor_targets
  WHERE container_participant_id = p_participant AND cycle_id IS NULL AND is_current = true;

  SELECT * INTO v_current FROM public.contributor_targets
  WHERE container_participant_id = p_participant AND cycle_id = p_cycle AND is_current = true
  FOR UPDATE;

  -- The latest member-level override for this cycle decides (an "adjust" after a "skip"
  -- therefore un-skips, and a later adjust replaces an earlier one).
  SELECT override_type, new_target, new_currency INTO v_ov
  FROM public.pool_cycle_overrides
  WHERE container_id = v_cp.container_id
    AND cycle_start  = v_cycle.cycle_start
    AND member_id    = v_cp.workspace_member_id
    AND override_type IN ('skip_member', 'adjust_target')
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF v_ov.override_type = 'skip_member' THEN
    IF v_current.id IS NOT NULL THEN
      UPDATE public.contributor_targets SET is_current = false, superseded_at = now() WHERE id = v_current.id;
    END IF;
    RETURN;
  END IF;

  IF v_ov.override_type = 'adjust_target' THEN
    v_base := v_ov.new_target;
    v_cur  := COALESCE(v_ov.new_currency, v_standing.target_currency, v_current.target_currency);
  ELSIF v_standing.id IS NOT NULL THEN
    v_base := v_standing.target_amount;
    v_cur  := v_standing.target_currency;
  ELSE
    RETURN;  -- nothing to derive a target from
  END IF;

  -- Debt carried INTO this cycle that has not been released stays on top of the base.
  SELECT COALESCE(SUM(amount - released_amount), 0) INTO v_carry
  FROM public.cycle_carry_forwards
  WHERE container_participant_id = p_participant AND to_cycle_id = p_cycle AND currency = v_cur;

  v_desired := v_base + v_carry;

  IF v_current.id IS NOT NULL
     AND v_current.target_amount = v_desired
     AND v_current.target_currency = v_cur THEN
    RETURN;  -- already correct
  END IF;

  IF v_current.id IS NOT NULL THEN
    UPDATE public.contributor_targets SET is_current = false, superseded_at = now() WHERE id = v_current.id;
  END IF;

  INSERT INTO public.contributor_targets (
    container_participant_id, container_id, workspace_member_id,
    cycle_id, target_amount, target_currency, due_date, is_current, set_by
  ) VALUES (
    p_participant, v_cp.container_id, v_cp.workspace_member_id,
    p_cycle, v_desired, v_cur, COALESCE(v_current.due_date, v_cycle.cycle_end), true, p_set_by
  ) RETURNING id INTO v_new_id;

  IF v_current.id IS NOT NULL THEN
    UPDATE public.contributor_targets SET superseded_by = v_new_id WHERE id = v_current.id;
  END IF;
END;
$$;

-- ── every upcoming cycle of one participant ────────────────────────────────
CREATE OR REPLACE FUNCTION public.resync_upcoming_cycle_targets(p_participant uuid, p_set_by uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT cy.id
    FROM public.container_cycles cy
    JOIN public.container_participants cp ON cp.container_id = cy.container_id
    WHERE cp.id = p_participant AND cy.status = 'upcoming'
    ORDER BY cy.cycle_number
  LOOP
    PERFORM public.resync_cycle_target(p_participant, r.id, p_set_by);
  END LOOP;
END;
$$;

-- ── EP-07: standing target change reaches upcoming cycles, same transaction ─
-- Same signature and behaviour as migration 001's version, plus the resync step.
CREATE OR REPLACE FUNCTION public.set_contributor_target_atomic(
  p_container_participant_id uuid, p_container_id uuid, p_workspace_member_id uuid,
  p_target_amount numeric, p_target_currency text, p_due_date date, p_set_by uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_previous    public.contributor_targets;
  v_new         public.contributor_targets;
  v_attempts    int := 0;
  v_max_retries CONSTANT int := 5;
BEGIN
  LOOP
    v_attempts := v_attempts + 1;

    -- Lock and supersede the current event-level target (cycle_id IS NULL).
    SELECT * INTO v_previous
    FROM public.contributor_targets
    WHERE container_participant_id = p_container_participant_id
      AND cycle_id IS NULL
      AND is_current = true
    FOR UPDATE;

    BEGIN
      IF v_previous.id IS NOT NULL THEN
        UPDATE public.contributor_targets
        SET is_current = false, superseded_at = now()
        WHERE id = v_previous.id;
      END IF;

      INSERT INTO public.contributor_targets (
        container_participant_id, container_id, workspace_member_id,
        cycle_id, target_amount, target_currency, due_date, is_current, set_by
      ) VALUES (
        p_container_participant_id, p_container_id, p_workspace_member_id,
        NULL, p_target_amount, p_target_currency, p_due_date, true, p_set_by
      ) RETURNING * INTO v_new;

      EXIT;
    EXCEPTION
      WHEN unique_violation THEN
        -- Lost a race with a concurrent target write; retry against the winner's row.
        IF v_attempts >= v_max_retries THEN
          RAISE EXCEPTION 'set_contributor_target_atomic: exceeded % retries resolving concurrent target update for participant %',
            v_max_retries, p_container_participant_id;
        END IF;
    END;
  END LOOP;

  IF v_previous.id IS NOT NULL THEN
    UPDATE public.contributor_targets SET superseded_by = v_new.id WHERE id = v_previous.id;
    v_previous.superseded_by := v_new.id;
  END IF;

  -- EP-07: bring the participant's UPCOMING cycles in line (open and closed cycles keep
  -- the amount members were billed). No-op for events, which have no cycles.
  PERFORM public.resync_upcoming_cycle_targets(p_container_participant_id, p_set_by);

  RETURN jsonb_build_object(
    'new_target',      to_jsonb(v_new),
    'previous_target', CASE WHEN v_previous.id IS NULL THEN NULL ELSE to_jsonb(v_previous) END
  );
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'Failed to set contributor target: %', SQLERRM;
END;
$$;

-- ── EP-05 / EP-06: override + target change, one transaction ───────────────
CREATE OR REPLACE FUNCTION public.apply_cycle_override_atomic(
  p_container_id  uuid,
  p_cycle_id      uuid,
  p_override_type text,
  p_member_id     uuid,
  p_new_target    numeric,
  p_new_currency  text,
  p_reason        text,
  p_created_by    uuid
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cycle    public.container_cycles;
  v_cp       public.container_participants;
  v_override public.pool_cycle_overrides;
  v_owed_in  numeric;
BEGIN
  -- Serialise every override on this cycle.
  SELECT * INTO v_cycle FROM public.container_cycles
  WHERE id = p_cycle_id AND container_id = p_container_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cycle not found' USING ERRCODE = 'KT404'; END IF;
  IF v_cycle.status NOT IN ('upcoming', 'open') THEN
    RAISE EXCEPTION 'Can only override upcoming or open cycles' USING ERRCODE = 'KT422';
  END IF;

  IF p_override_type = 'pause_pool' THEN
    INSERT INTO public.pool_cycle_overrides (container_id, cycle_start, override_type, reason, created_by)
    VALUES (p_container_id, v_cycle.cycle_start, 'pause_pool', p_reason, p_created_by)
    RETURNING * INTO v_override;
    UPDATE public.container_cycles SET status = 'skipped' WHERE id = p_cycle_id;
    RETURN jsonb_build_object('override', to_jsonb(v_override));
  END IF;

  IF p_override_type NOT IN ('skip_member', 'adjust_target') THEN
    RAISE EXCEPTION 'Unknown override type' USING ERRCODE = 'KT422';
  END IF;

  SELECT * INTO v_cp FROM public.container_participants
  WHERE container_id = p_container_id AND workspace_member_id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Participant not found in this container' USING ERRCODE = 'KT404'; END IF;

  IF p_override_type = 'adjust_target' AND (p_new_target IS NULL OR p_new_target <= 0) THEN
    RAISE EXCEPTION 'new_target must be greater than zero' USING ERRCODE = 'KT422';
  END IF;

  IF p_override_type = 'skip_member' THEN
    -- Excusing someone must not hide money that is already in flight or owed.
    IF EXISTS (
      SELECT 1 FROM public.ledger_entries
      WHERE cycle_id = p_cycle_id AND contributor_id = p_member_id
        AND entry_type <> 'expense' AND status <> 'reversed'
    ) THEN
      RAISE EXCEPTION 'This member already has payments recorded for this cycle. Adjust the target instead of skipping.'
        USING ERRCODE = 'KT409';
    END IF;

    SELECT COALESCE(SUM(amount - released_amount), 0) INTO v_owed_in
    FROM public.cycle_carry_forwards
    WHERE container_participant_id = v_cp.id AND to_cycle_id = p_cycle_id;
    IF v_owed_in > 0 THEN
      RAISE EXCEPTION 'This cycle includes % carried forward from an earlier cycle. Adjust the target instead of skipping.', v_owed_in
        USING ERRCODE = 'KT409';
    END IF;
  END IF;

  -- clock_timestamp(), not the column default now(): "latest override wins" must stay
  -- deterministic even when two overrides are written inside one transaction.
  INSERT INTO public.pool_cycle_overrides (
    container_id, cycle_start, override_type, member_id, new_target, new_currency, reason, created_by, created_at
  ) VALUES (
    p_container_id, v_cycle.cycle_start, p_override_type, p_member_id,
    CASE WHEN p_override_type = 'adjust_target' THEN p_new_target END,
    CASE WHEN p_override_type = 'adjust_target' THEN p_new_currency END,
    p_reason, p_created_by, clock_timestamp()
  ) RETURNING * INTO v_override;

  -- The point of the whole function: change the amount members are actually billed.
  PERFORM public.resync_cycle_target(v_cp.id, p_cycle_id, p_created_by);

  RETURN jsonb_build_object('override', to_jsonb(v_override));
END;
$$;

-- ── EP-09: late-confirmed payments release carried-forward debt ────────────
CREATE OR REPLACE FUNCTION public.reconcile_carry_forward(p_cycle uuid, p_contributor uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cf          public.cycle_carry_forwards;
  v_target      numeric;
  v_paid        numeric;
  v_outstanding numeric;
  v_delta       numeric;
  v_to          public.contributor_targets;
  v_new_id      uuid;
BEGIN
  -- The row lock makes concurrent confirmations take turns, so one payment can never
  -- release the same debt twice.
  SELECT * INTO v_cf FROM public.cycle_carry_forwards
  WHERE from_cycle_id = p_cycle AND workspace_member_id = p_contributor
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT target_amount INTO v_target FROM public.contributor_targets
  WHERE container_participant_id = v_cf.container_participant_id AND cycle_id = p_cycle AND is_current = true;
  IF NOT FOUND THEN RETURN; END IF;

  -- Same definition of "paid" as the lifecycle job: PAID statuses, credits only.
  SELECT COALESCE(SUM(base_amount), 0) INTO v_paid
  FROM public.ledger_entries
  WHERE cycle_id = p_cycle AND contributor_id = p_contributor
    AND status IN ('confirmed', 'resolved') AND entry_type <> 'expense';

  v_outstanding := GREATEST(v_target - v_paid, 0);
  -- Debt the member no longer owes = what was carried minus what is still outstanding.
  v_delta := GREATEST(v_cf.amount - v_outstanding, 0) - v_cf.released_amount;
  IF v_delta <= 0 THEN RETURN; END IF;

  SELECT * INTO v_to FROM public.contributor_targets
  WHERE container_participant_id = v_cf.container_participant_id AND cycle_id = v_cf.to_cycle_id AND is_current = true
  FOR UPDATE;

  UPDATE public.cycle_carry_forwards SET released_amount = released_amount + v_delta WHERE id = v_cf.id;

  IF v_to.id IS NOT NULL THEN
    UPDATE public.contributor_targets SET is_current = false, superseded_at = now() WHERE id = v_to.id;

    INSERT INTO public.contributor_targets (
      container_participant_id, container_id, workspace_member_id,
      cycle_id, target_amount, target_currency, due_date, is_current, set_by
    ) VALUES (
      v_to.container_participant_id, v_to.container_id, v_to.workspace_member_id,
      v_to.cycle_id, GREATEST(v_to.target_amount - v_delta, 0), v_to.target_currency, v_to.due_date, true, v_to.set_by
    ) RETURNING id INTO v_new_id;

    UPDATE public.contributor_targets SET superseded_by = v_new_id WHERE id = v_to.id;

    -- If that cycle has itself closed and carried ITS shortfall on, that shortfall just
    -- shrank too: follow the chain.
    PERFORM public.reconcile_carry_forward(v_cf.to_cycle_id, p_contributor);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_reconcile_carry_forward()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.cycle_id IS NOT NULL
     AND NEW.contributor_id IS NOT NULL
     AND NEW.entry_type <> 'expense'
     AND NEW.status IN ('confirmed', 'resolved') THEN
    PERFORM public.reconcile_carry_forward(NEW.cycle_id, NEW.contributor_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_reconcile_carry_forward ON public.ledger_entries;
CREATE TRIGGER trg_ledger_reconcile_carry_forward
  AFTER INSERT OR UPDATE OF status, base_amount, cycle_id ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.trg_reconcile_carry_forward();

-- Nothing here is callable from the public API (same rule as migration 002).
REVOKE ALL ON FUNCTION public.resync_cycle_target(uuid, uuid, uuid)            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resync_upcoming_cycle_targets(uuid, uuid)        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_cycle_override_atomic(uuid, uuid, text, uuid, numeric, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_carry_forward(uuid, uuid)              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_reconcile_carry_forward()                    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_contributor_target_atomic(uuid, uuid, uuid, numeric, text, date, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resync_cycle_target(uuid, uuid, uuid)            TO service_role;
GRANT EXECUTE ON FUNCTION public.resync_upcoming_cycle_targets(uuid, uuid)        TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_cycle_override_atomic(uuid, uuid, text, uuid, numeric, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_carry_forward(uuid, uuid)              TO service_role;
GRANT EXECUTE ON FUNCTION public.trg_reconcile_carry_forward()                    TO service_role;
GRANT EXECUTE ON FUNCTION public.set_contributor_target_atomic(uuid, uuid, uuid, numeric, text, date, uuid) TO service_role;
