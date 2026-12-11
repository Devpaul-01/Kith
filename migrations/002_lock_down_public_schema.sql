-- 002_lock_down_public_schema.sql
--
-- Closes audit finding SEC-001.
--
-- All Kith data access goes through the Express API using the service_role key
-- (which bypasses RLS). The browser only uses supabase-js for GoTrue auth calls,
-- never for tables or RPCs. Supabase's default grants nevertheless let the public
-- anon key (shipped in the frontend bundle) read and write every table and call
-- the SECURITY DEFINER functions through PostgREST.
--
-- This migration:
--   1. enables row level security on every table in `public` (no policies:
--      anon/authenticated get nothing; service_role keeps full access),
--   2. revokes table / sequence privileges from anon and authenticated,
--   3. revokes EXECUTE on every function from PUBLIC, anon and authenticated
--      and re-grants it to service_role only,
--   4. changes default privileges so future objects are not exposed again.
--
-- Idempotent: safe to run more than once.

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname);
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

GRANT ALL ON ALL TABLES    IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
