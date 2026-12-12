-- 003_resolve_dispute_with_outcome.sql
--
-- Disputes used to have a single outcome: resolve -> the entry becomes
-- 'resolved', which the app counts as PAID. So "the payment never arrived" and
-- "the payment is fine" ended up identical, and the money still counted.
--
-- This ADDS a new function (it does not redefine resolve_dispute_atomic, whose
-- hosted definition is newer than this repo's) that resolves the dispute with
-- an explicit outcome in one transaction:
--
--   payment_valid    -> same as before: entry 'resolved' (counts as paid)
--   payment_invalid  -> entry 'resolved' AND a confirmed negative reversal row
--                       that cancels what the entry counted for (its amount plus
--                       any confirmed corrections), so the net is 0 while the
--                       full history stays in the ledger (rows are append-only).
--
-- A reversal of an expense is stored as a negative 'expense' so spend totals
-- are cancelled, mirroring how corrections of expenses are recorded.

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
  v_entry      public.ledger_entries;
  v_result     jsonb;
  v_effective  numeric(15,2);
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('payment_valid', 'payment_invalid') THEN
    RAISE EXCEPTION 'INVALID_OUTCOME';
  END IF;

  -- Lock the dispute and its entry so two admins cannot resolve (and reverse) twice.
  SELECT le.* INTO v_entry
    FROM public.disputes d
    JOIN public.ledger_entries le ON le.id = d.ledger_entry_id
   WHERE d.id = p_dispute_id AND d.status = 'open'
     FOR UPDATE OF d, le;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DISPUTE_NOT_OPEN';
  END IF;

  v_result := public.resolve_dispute_atomic(p_dispute_id, p_resolution_note, p_resolved_by, p_resolved_at);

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
        'confirmed', p_resolved_by, v_entry.id, p_resolved_at, p_resolved_by
      );
    END IF;
  END IF;

  RETURN v_result || jsonb_build_object('outcome', p_outcome);
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_dispute_with_outcome_atomic(uuid, text, uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_dispute_with_outcome_atomic(uuid, text, uuid, timestamptz, text) TO service_role;
