-- 008_convert_event_once.sql
--
-- Audit EP-15: "Convert to recurring" could be repeated (double click, retry, two admins)
-- and every call created another recurring pool from the same event, each with a full copy
-- of the participants.
--
-- 1. convert_event_to_recurring_atomic now refuses when a live pool already exists for the
--    source event. It already locks the source row FOR UPDATE, so concurrent calls queue and
--    the second one sees the first one's pool.
-- 2. A partial unique index makes the same rule structural (one live conversion per source
--    event). Soft-deleted conversions do not count, so an admin can delete a mistaken pool and
--    convert again.
--
-- The index is only created when no duplicates already exist; otherwise a WARNING lists how
-- many sources are affected and the RPC check still protects every new conversion. Clean up
-- the duplicates (soft-delete the extra pools), then re-run this file.
--
-- Forward-only, idempotent, no data is changed.
-- Rollback: DROP INDEX public.uq_containers_one_live_conversion; restore the function from 001.

CREATE OR REPLACE FUNCTION public.convert_event_to_recurring_atomic(
  p_source_container_id uuid, p_workspace_id uuid, p_new_name text, p_recurrence_cadence text,
  p_recurrence_days integer, p_recurrence_start date, p_recurrence_end date,
  p_carry_forward_unpaid boolean, p_created_by uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_source public.containers;
  v_new    public.containers;
BEGIN
  SELECT * INTO v_source
  FROM public.containers
  WHERE id = p_source_container_id
    AND workspace_id = p_workspace_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF v_source.id IS NULL THEN
    RAISE EXCEPTION 'Source container % not found', p_source_container_id;
  END IF;

  -- EP-15: one live conversion per event.
  IF EXISTS (
    SELECT 1 FROM public.containers
    WHERE converted_from_id = p_source_container_id AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'This event has already been converted to a recurring pool';
  END IF;

  INSERT INTO public.containers (
    workspace_id, name, subtitle, description, container_type,
    enable_money, enable_tasks,
    event_type_category,
    recurrence_cadence, recurrence_days, recurrence_start, recurrence_end,
    carry_forward_unpaid, auto_generate_cycles,
    budget_target, budget_currency,
    converted_from_id, created_by
  )
  VALUES (
    p_workspace_id, p_new_name, v_source.subtitle, v_source.description, 'recurring',
    v_source.enable_money, v_source.enable_tasks,
    v_source.event_type_category,
    p_recurrence_cadence, p_recurrence_days, p_recurrence_start, p_recurrence_end,
    p_carry_forward_unpaid, true,
    v_source.budget_target, v_source.budget_currency,
    p_source_container_id, p_created_by
  )
  RETURNING * INTO v_new;

  -- Copy participants across (targets are intentionally NOT copied: the new pool's
  -- per-cycle targets come from the normal set-target flow / cycle generation).
  INSERT INTO public.container_participants (
    container_id, workspace_member_id, role, money_enabled, tasks_enabled,
    notes, exclude_from_public, added_by
  )
  SELECT
    v_new.id, cp.workspace_member_id, cp.role, cp.money_enabled, cp.tasks_enabled,
    cp.notes, cp.exclude_from_public, p_created_by
  FROM public.container_participants cp
  WHERE cp.container_id = p_source_container_id;

  RETURN to_jsonb(v_new);
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'Failed to convert container to recurring: %', SQLERRM;
END;
$$;

DO $$
DECLARE v_dupes int;
BEGIN
  SELECT count(*) INTO v_dupes FROM (
    SELECT converted_from_id FROM public.containers
    WHERE converted_from_id IS NOT NULL AND deleted_at IS NULL
    GROUP BY converted_from_id HAVING count(*) > 1
  ) d;

  IF v_dupes > 0 THEN
    RAISE WARNING 'uq_containers_one_live_conversion NOT created: % event(s) already have more than one live recurring pool. Soft-delete the extras and re-run this migration. New conversions are still blocked by the RPC check.', v_dupes;
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS uq_containers_one_live_conversion
      ON public.containers (converted_from_id)
      WHERE converted_from_id IS NOT NULL AND deleted_at IS NULL;
  END IF;
END $$;
