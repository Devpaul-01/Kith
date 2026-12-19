-- 006_ledger_container_open_guard.sql
--
-- Events & Pools audit finding EP-11.
--
-- POST /containers/:id/ledger accepted (and, for admins, auto-confirmed) new
-- contributions and expenses on completed, archived, cancelled and soft-deleted
-- containers, and on containers with money tracking switched off. The API now
-- answers 409 first; this trigger is the race-proof backstop for BOTH insert paths
-- (the idempotency-key INSERT and create_ledger_entry_checked), so a container that
-- is completed or deleted a millisecond before the insert still cannot take money.
--
-- Scope: only user-created money (entry_type 'contribution' or 'expense') on INSERT.
-- Corrections, reversals and dispute resolutions (which settle money that already
-- exists) are deliberately not blocked, and neither is confirming or rejecting an
-- entry that was submitted before the container closed.
--
-- Forward-only and additive; existing rows are not examined or modified.
-- Rollback: DROP TRIGGER trg_ledger_container_open ON public.ledger_entries;
--           DROP FUNCTION public.enforce_container_open_for_money();
-- Idempotent.

CREATE OR REPLACE FUNCTION public.enforce_container_open_for_money()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_status       text;
  v_deleted_at   timestamptz;
  v_enable_money boolean;
BEGIN
  IF NEW.entry_type NOT IN ('contribution', 'expense') THEN
    RETURN NEW;
  END IF;

  -- FOR SHARE: a concurrent "complete" / "delete" (which updates the container row)
  -- either finishes first and we see its result, or waits for this insert.
  SELECT status, deleted_at, enable_money
    INTO v_status, v_deleted_at, v_enable_money
  FROM public.containers
  WHERE id = NEW.container_id
  FOR SHARE;

  IF NOT FOUND
     OR v_deleted_at IS NOT NULL
     OR v_status <> 'active'
     OR NOT v_enable_money THEN
    RAISE EXCEPTION 'Container % is not open for new money entries', NEW.container_id
      USING ERRCODE = 'KT409';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_container_open ON public.ledger_entries;
CREATE TRIGGER trg_ledger_container_open
  BEFORE INSERT ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.enforce_container_open_for_money();

REVOKE ALL ON FUNCTION public.enforce_container_open_for_money() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_container_open_for_money() TO service_role;
