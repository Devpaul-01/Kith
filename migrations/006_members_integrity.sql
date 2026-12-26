-- 006_members_integrity.sql
--
-- For a database ALREADY built from 001_schema.sql (fresh databases get all of
-- this from 001). Apply it BEFORE deploying the matching API: PATCH member calls
-- update_member_with_history(). Safe to run more than once.
--
-- One data change: a login-less proxy recorded as 'admin' becomes 'member'. It
-- could never sign in, so nobody loses access.
--
-- Afterwards, check for workspaces that already have no usable admin. The new
-- guard cannot repair these; promote someone by hand.
--   SELECT w.id, w.name FROM public.workspaces w
--    WHERE w.deleted_at IS NULL AND NOT EXISTS (
--      SELECT 1 FROM public.workspace_members m
--       WHERE m.workspace_id = w.id AND m.role = 'admin' AND m.is_active
--         AND m.deleted_at IS NULL AND m.user_id IS NOT NULL);
-- And for proxy managers pointing into another workspace (audit F-15):
--   SELECT m.id, m.workspace_id, m.proxy_managed_by FROM public.workspace_members m
--     JOIN public.workspace_members g ON g.id = m.proxy_managed_by
--    WHERE g.workspace_id <> m.workspace_id;

BEGIN;

-- F-08: a proxy has no login, so it cannot be an admin.
UPDATE public.workspace_members SET role = 'member' WHERE is_proxy AND role = 'admin';

ALTER TABLE public.workspace_members DROP CONSTRAINT IF EXISTS workspace_members_proxy_not_admin;
ALTER TABLE public.workspace_members
  ADD CONSTRAINT workspace_members_proxy_not_admin CHECK (NOT (is_proxy AND role = 'admin'));

-- F-06 / F-08: a live workspace keeps at least one admin who can actually sign in
-- (active, not removed, linked to a login). Enforced here because an application
-- check followed by a write cannot stop two admins removing each other at once.
-- Locking the workspace row makes such changes take turns: the second one waits
-- for the first to commit and then counts what is really left.
-- A change of user_id alone (auth user deleted: ON DELETE SET NULL) is
-- deliberately not covered, so that deleting an account is never blocked.
CREATE OR REPLACE FUNCTION public.enforce_workspace_keeps_admin()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.role = 'admin' AND NEW.is_active AND NEW.deleted_at IS NULL THEN
    RETURN NULL;
  END IF;

  -- A deleted (or cascading-away) workspace has nobody left to administer it.
  PERFORM 1 FROM public.workspaces
   WHERE id = OLD.workspace_id AND deleted_at IS NULL
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.workspace_members
     WHERE workspace_id = OLD.workspace_id
       AND role = 'admin' AND is_active AND deleted_at IS NULL AND user_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'workspace % must keep at least one active admin', OLD.workspace_id
      USING ERRCODE = 'KTH01';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_members_keep_admin ON public.workspace_members;
CREATE CONSTRAINT TRIGGER trg_members_keep_admin
  AFTER UPDATE OF role, is_active, deleted_at OR DELETE ON public.workspace_members
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  WHEN (OLD.role = 'admin' AND OLD.is_active AND OLD.deleted_at IS NULL AND OLD.user_id IS NOT NULL)
  EXECUTE FUNCTION public.enforce_workspace_keeps_admin();

-- F-09 / S-4: one transaction for "check the version, change the member, record
-- what changed". The row lock makes a second writer with the same version see the
-- first one's updated_at and get 'conflict'; a failed history insert undoes the change.
-- FOR NO KEY UPDATE (not FOR UPDATE): history rows reference members by foreign key.
CREATE OR REPLACE FUNCTION public.update_member_with_history(
  p_workspace_id        uuid,
  p_member_id           uuid,
  p_actor_member_id     uuid,
  p_change_source       text,
  p_updates             jsonb,
  p_expected_updated_at timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old public.workspace_members;
  v_new public.workspace_members;
BEGIN
  SELECT * INTO v_old FROM public.workspace_members
   WHERE id = p_member_id AND workspace_id = p_workspace_id AND deleted_at IS NULL
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF p_expected_updated_at IS NOT NULL AND v_old.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('status', 'conflict');
  END IF;

  v_new := jsonb_populate_record(v_old, p_updates);

  -- Only these columns can ever be written through this function.
  -- updated_at is set by the workspace_members_updated_at trigger.
  UPDATE public.workspace_members SET
    display_name          = v_new.display_name,
    relationship_to_head  = v_new.relationship_to_head,
    relationship_category = v_new.relationship_category,
    date_of_birth         = v_new.date_of_birth,
    role                  = v_new.role,
    is_proxy              = v_new.is_proxy,
    proxy_managed_by      = v_new.proxy_managed_by,
    is_active             = v_new.is_active,
    admin_notes           = v_new.admin_notes
  WHERE id = p_member_id
  RETURNING * INTO v_new;

  INSERT INTO public.member_profile_audit (workspace_member_id, changed_by, field_name, old_value, new_value, change_source)
  SELECT p_member_id, p_actor_member_id, f.name, to_jsonb(v_old) ->> f.name, to_jsonb(v_new) ->> f.name, p_change_source
    FROM jsonb_object_keys(p_updates) AS f(name)
   WHERE (to_jsonb(v_old) -> f.name) IS DISTINCT FROM (to_jsonb(v_new) -> f.name);

  RETURN jsonb_build_object('status', 'ok', 'member', to_jsonb(v_new));
END;
$$;

-- Same lock-down as the SEC-001 block in 001: only the API's service role may call these.
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) = 3 THEN
    REVOKE ALL ON FUNCTION public.enforce_workspace_keeps_admin() FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION public.update_member_with_history(uuid, uuid, uuid, text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.enforce_workspace_keeps_admin() TO service_role;
    GRANT EXECUTE ON FUNCTION public.update_member_with_history(uuid, uuid, uuid, text, jsonb, timestamptz) TO service_role;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
