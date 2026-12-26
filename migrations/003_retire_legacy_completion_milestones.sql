-- 003: one-time cleanup of milestones that event completion used to auto-create
-- (audit TL-12). The timeline no longer hides them at read time, so until this runs
-- they appear next to their completed event.
--
-- A row is retired only if it matches EVERY trait of what the old code wrote:
-- "<name> completed" title, completion date, type custom, the outcome text as its
-- description, no photos, never edited, and created within a minute of completion.
-- A title and date match alone is never enough. It is a soft delete, safe to run
-- again. Preview by running the SELECT inside the CTE first.
--
-- Rollback: every retired id is recorded in audit_log with action
-- 'milestone.deleted' and metadata.reason = 'legacy_completion_duplicate':
--   UPDATE public.milestones SET deleted_at = NULL WHERE id IN (
--     SELECT target_id FROM public.audit_log
--      WHERE metadata->>'reason' = 'legacy_completion_duplicate');

WITH legacy AS (
  SELECT DISTINCT m.id
    FROM public.milestones m
    JOIN public.containers c
      ON c.workspace_id = m.workspace_id
     AND m.title = c.name || ' completed'
     AND m.milestone_date = (c.completed_at AT TIME ZONE 'UTC')::date
   WHERE m.deleted_at IS NULL
     AND c.deleted_at IS NULL
     AND c.completed_at IS NOT NULL
     AND m.milestone_type = 'custom'
     AND m.description IS NOT DISTINCT FROM c.outcome_details
     AND m.photos = '[]'::jsonb
     AND m.updated_at = m.created_at
     AND m.created_at BETWEEN c.completed_at - interval '1 minute' AND c.completed_at + interval '1 minute'
), retired AS (
  UPDATE public.milestones m
     SET deleted_at = now()
    FROM legacy
   WHERE m.id = legacy.id
  RETURNING m.id, m.workspace_id, m.title
)
INSERT INTO public.audit_log (workspace_id, action, target_type, target_id, metadata)
SELECT workspace_id, 'milestone.deleted', 'milestone', id,
       jsonb_build_object('title', title, 'reason', 'legacy_completion_duplicate')
  FROM retired;
