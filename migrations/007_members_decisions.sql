-- 007_members_decisions.sql
--
-- Run after 006, for a database already built from an earlier 001 (fresh databases
-- get all of this from 001). Apply before deploying the matching API. Safe to re-run.
--
-- Data changes:
--   * people without a login become proxy members (role 'member')
--   * proxies with no working manager are given the longest-standing admin

BEGIN;

-- Losing admin powers hands that admin's proxies to the longest-standing admin, and
-- removing someone with a login cancels the workspace's unused invite links (links
-- are not tied to a person, so any of them would let that person straight back in).
CREATE OR REPLACE FUNCTION public.release_member_access() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path = public
    AS $$
BEGIN
  IF OLD.role = 'admin' AND OLD.is_active AND OLD.deleted_at IS NULL
     AND NOT (NEW.role = 'admin' AND NEW.is_active AND NEW.deleted_at IS NULL) THEN
    UPDATE public.workspace_members SET proxy_managed_by = (
      SELECT a.id FROM public.workspace_members a
       WHERE a.workspace_id = NEW.workspace_id AND a.role = 'admin' AND a.is_active
         AND a.deleted_at IS NULL AND a.user_id IS NOT NULL
       ORDER BY a.joined_at, a.id LIMIT 1)
     WHERE proxy_managed_by = NEW.id AND deleted_at IS NULL;
  END IF;

  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND NEW.user_id IS NOT NULL THEN
    DELETE FROM public.invite_links WHERE workspace_id = NEW.workspace_id AND used_at IS NULL;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_members_release_access ON public.workspace_members;
CREATE TRIGGER trg_members_release_access
    AFTER UPDATE OF role, is_active, deleted_at ON public.workspace_members
    FOR EACH ROW EXECUTE FUNCTION public.release_member_access();

UPDATE public.workspace_members SET is_proxy = true, role = 'member'
 WHERE user_id IS NULL AND NOT is_proxy;

UPDATE public.workspace_members p SET proxy_managed_by = (
    SELECT a.id FROM public.workspace_members a
     WHERE a.workspace_id = p.workspace_id AND a.role = 'admin' AND a.is_active
       AND a.deleted_at IS NULL AND a.user_id IS NOT NULL
     ORDER BY a.joined_at, a.id LIMIT 1)
 WHERE p.is_proxy AND p.deleted_at IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM public.workspace_members m
      WHERE m.id = p.proxy_managed_by AND m.workspace_id = p.workspace_id
        AND m.role = 'admin' AND m.is_active AND m.deleted_at IS NULL);

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) = 3 THEN
    REVOKE ALL ON FUNCTION public.release_member_access() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.release_member_access() TO service_role;
  END IF;
END $$;

COMMIT;
