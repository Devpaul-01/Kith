-- 003: atomic milestone photo append (audit TL-08, TL-14).
--
-- Apply to existing databases BEFORE deploying the code that calls it. Safe to run
-- more than once. Changes no rows. Fresh databases already get this from 001.
-- Rollback (after reverting the application):
--   DROP FUNCTION public.append_milestone_photo(uuid, uuid, jsonb);

CREATE OR REPLACE FUNCTION public.append_milestone_photo(
  p_workspace_id uuid,
  p_milestone_id uuid,
  p_photo        jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.milestones;
BEGIN
  IF p_photo IS NULL OR coalesce(p_photo->>'url', '') = '' THEN
    RAISE EXCEPTION 'INVALID_PHOTO';
  END IF;

  -- One statement: concurrent callers queue on the row lock and each one re-reads
  -- the latest photos array, so no append is lost and no path is added twice.
  UPDATE public.milestones
     SET photos = photos || jsonb_build_array(p_photo), updated_at = now()
   WHERE id = p_milestone_id
     AND workspace_id = p_workspace_id
     AND deleted_at IS NULL
     AND NOT photos @> jsonb_build_array(jsonb_build_object('url', p_photo->>'url'))
  RETURNING * INTO v_row;

  IF FOUND THEN
    RETURN jsonb_build_object('status', 'ok', 'milestone', to_jsonb(v_row));
  END IF;

  IF EXISTS (SELECT 1 FROM public.milestones
              WHERE id = p_milestone_id AND workspace_id = p_workspace_id AND deleted_at IS NULL) THEN
    RETURN jsonb_build_object('status', 'duplicate');
  END IF;

  RETURN jsonb_build_object('status', 'not_found');
END;
$$;

REVOKE ALL ON FUNCTION public.append_milestone_photo(uuid, uuid, jsonb) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.append_milestone_photo(uuid, uuid, jsonb) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.append_milestone_photo(uuid, uuid, jsonb) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.append_milestone_photo(uuid, uuid, jsonb) TO service_role;
  END IF;
END $$;
