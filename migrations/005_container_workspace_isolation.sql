-- 005_container_workspace_isolation.sql
--
-- Events & Pools audit findings EP-01 / EP-03.
--
-- The API talks to Postgres with the service-role key, which bypasses RLS, so the
-- only thing that kept one family's members out of another family's event was an
-- application-level check, and it was missing on two paths (import from group, and
-- cycle overrides). This migration makes the rule a database invariant too:
--
--   * a container_participants row must point at a member of the SAME workspace as
--     its container, and
--   * a pool_cycle_overrides row that names a member must name a member of the same
--     workspace as its container.
--
-- Forward-only and additive: two trigger functions and two triggers. It does not
-- touch existing rows, so it cannot fail on production data. Rows that already
-- violate the rule (if any exist) are reported as a WARNING below and left for a
-- human to review; they are never deleted or rewritten automatically.
--
-- Rollback: DROP TRIGGER trg_participant_same_workspace ON public.container_participants;
--           DROP TRIGGER trg_override_member_same_workspace ON public.pool_cycle_overrides;
--           DROP FUNCTION public.enforce_participant_same_workspace();
--           DROP FUNCTION public.enforce_override_member_same_workspace();
--
-- Idempotent: safe to run more than once.

CREATE OR REPLACE FUNCTION public.enforce_participant_same_workspace()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.containers c
    JOIN public.workspace_members m ON m.workspace_id = c.workspace_id
    WHERE c.id = NEW.container_id
      AND m.id = NEW.workspace_member_id
  ) THEN
    RAISE EXCEPTION 'container_participants: member % does not belong to the workspace of container %',
      NEW.workspace_member_id, NEW.container_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_participant_same_workspace ON public.container_participants;
CREATE TRIGGER trg_participant_same_workspace
  BEFORE INSERT OR UPDATE OF container_id, workspace_member_id ON public.container_participants
  FOR EACH ROW EXECUTE FUNCTION public.enforce_participant_same_workspace();

CREATE OR REPLACE FUNCTION public.enforce_override_member_same_workspace()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.member_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.containers c
    JOIN public.workspace_members m ON m.workspace_id = c.workspace_id
    WHERE c.id = NEW.container_id
      AND m.id = NEW.member_id
  ) THEN
    RAISE EXCEPTION 'pool_cycle_overrides: member % does not belong to the workspace of container %',
      NEW.member_id, NEW.container_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_override_member_same_workspace ON public.pool_cycle_overrides;
CREATE TRIGGER trg_override_member_same_workspace
  BEFORE INSERT OR UPDATE OF container_id, member_id ON public.pool_cycle_overrides
  FOR EACH ROW EXECUTE FUNCTION public.enforce_override_member_same_workspace();

-- Same exposure rules as migration 002: nothing here is callable from the public API.
REVOKE ALL ON FUNCTION public.enforce_participant_same_workspace()       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_override_member_same_workspace()   FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_participant_same_workspace()     TO service_role;
GRANT EXECUTE ON FUNCTION public.enforce_override_member_same_workspace() TO service_role;

-- Report (do not fix) any pre-existing cross-workspace rows so they can be reviewed.
DO $$
DECLARE
  v_participants integer;
  v_overrides    integer;
BEGIN
  SELECT count(*) INTO v_participants
  FROM public.container_participants cp
  JOIN public.containers c        ON c.id = cp.container_id
  JOIN public.workspace_members m ON m.id = cp.workspace_member_id
  WHERE m.workspace_id <> c.workspace_id;

  SELECT count(*) INTO v_overrides
  FROM public.pool_cycle_overrides o
  JOIN public.containers c        ON c.id = o.container_id
  JOIN public.workspace_members m ON m.id = o.member_id
  WHERE m.workspace_id <> c.workspace_id;

  IF v_participants > 0 OR v_overrides > 0 THEN
    RAISE WARNING '005_container_workspace_isolation: % cross-workspace participant row(s) and % cross-workspace override row(s) already exist and need manual review (not modified).',
      v_participants, v_overrides;
  END IF;
END $$;
