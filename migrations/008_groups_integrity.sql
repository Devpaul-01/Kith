-- 008_groups_integrity.sql
--
-- For a database ALREADY built from 001_schema.sql (fresh databases get all of
-- this from 001). Apply it BEFORE deploying the matching API: creating a group
-- and adding group members call these functions. Safe to run more than once.
-- It changes no table and no data.
--
-- (Numbered 008: production has already had 002-007, which were then removed
-- from this folder. This file depends on none of them.)
--
-- Rollback: redeploy the previous API first, then
--   DROP FUNCTION public.create_group_with_members(uuid, text, text, uuid, uuid[]);
--   DROP FUNCTION public.add_group_members_atomic(uuid, uuid, uuid[], uuid);

BEGIN;

-- ── Group writes ─────────────────────────────────────────────────────
-- Called by services/group.service.js. Each function is one transaction, so a
-- group is never saved with only some of the members it was asked to have.
CREATE OR REPLACE FUNCTION public.create_group_with_members(
  p_workspace_id uuid,
  p_name         text,
  p_description  text,
  p_created_by   uuid,
  p_member_ids   uuid[]
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_group public.groups;
  v_added integer;
BEGIN
  INSERT INTO public.groups (workspace_id, name, description, created_by)
  VALUES (p_workspace_id, p_name, p_description, p_created_by)
  RETURNING * INTO v_group;

  -- Only live members of this workspace; other ids are ignored.
  INSERT INTO public.group_members (group_id, workspace_member_id, added_by)
  SELECT v_group.id, m.id, p_created_by
    FROM public.workspace_members m
   WHERE m.workspace_id = p_workspace_id AND m.deleted_at IS NULL
     AND m.id = ANY (p_member_ids)
  ON CONFLICT (group_id, workspace_member_id) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;

  RETURN jsonb_build_object('group', to_jsonb(v_group), 'added_count', v_added);
END;
$$;

CREATE OR REPLACE FUNCTION public.add_group_members_atomic(
  p_workspace_id uuid,
  p_group_id     uuid,
  p_member_ids   uuid[],
  p_added_by     uuid
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_added   integer;
  v_invalid integer;
BEGIN
  -- Holds the group until commit. A delete that got there first makes this wait
  -- and then find nothing; a later delete waits and cascades the new rows.
  PERFORM 1 FROM public.groups
   WHERE id = p_group_id AND workspace_id = p_workspace_id
     FOR KEY SHARE;
  IF NOT FOUND THEN
    -- Returned as data: not every server in front of Postgres passes SQLSTATE on.
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  SELECT count(*) INTO v_invalid
    FROM unnest(p_member_ids) AS requested(id)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.workspace_members m
      WHERE m.id = requested.id AND m.workspace_id = p_workspace_id AND m.deleted_at IS NULL);

  INSERT INTO public.group_members (group_id, workspace_member_id, added_by)
  SELECT p_group_id, m.id, p_added_by
    FROM public.workspace_members m
   WHERE m.workspace_id = p_workspace_id AND m.deleted_at IS NULL
     AND m.id = ANY (p_member_ids)
  ON CONFLICT (group_id, workspace_member_id) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;

  RETURN jsonb_build_object('status', 'ok', 'added_count', v_added, 'invalid_count', v_invalid);
END;
$$;

-- Same lock-down as the SEC-001 block in 001: only the API's service role may call these.
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) = 3 THEN
    REVOKE ALL ON FUNCTION public.create_group_with_members(uuid, text, text, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION public.add_group_members_atomic(uuid, uuid, uuid[], uuid) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.create_group_with_members(uuid, text, text, uuid, uuid[]) TO service_role;
    GRANT EXECUTE ON FUNCTION public.add_group_members_atomic(uuid, uuid, uuid[], uuid) TO service_role;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
