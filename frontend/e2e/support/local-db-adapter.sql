-- Test database only. Never apply this to a real Supabase project.
--
-- The local database stand-in used for end-to-end runs (@supabase/lite 0.11.0,
-- "postgres" driver) encodes jsonb RPC arguments twice, so a function receives a
-- JSON *string* holding the object or array the backend sent. Real PostgREST
-- passes the value through. Writes made through table routes are unaffected.
--
-- For every public function that takes jsonb, this keeps the real function under
-- a new name and puts a wrapper in its place that decodes the arguments, so the
-- application's own SQL runs on the values it would receive in production.
-- Safe to run more than once. Restart the stand-in afterwards.

CREATE OR REPLACE FUNCTION public.e2e_decode_jsonb(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(value) = 'string' AND left(value #>> '{}', 1) IN ('{', '[')
      THEN (value #>> '{}')::jsonb
    ELSE value
  END
$$;

DO $adapter$
DECLARE
  fn record;
  calls text;
BEGIN
  FOR fn IN
    SELECT p.oid, p.proname, p.proretset,
           pg_get_function_arguments(p.oid) AS arguments,
           pg_get_function_identity_arguments(p.oid) AS identity,
           pg_get_function_result(p.oid) AS result,
           p.proargtypes
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND 'jsonb'::regtype = ANY (p.proargtypes::oid[])
       AND p.proname NOT LIKE 'e2e\_%'
       AND p.proname NOT LIKE '%\_e2e\_inner'
       AND NOT EXISTS (
         SELECT 1 FROM pg_proc i
          WHERE i.pronamespace = p.pronamespace AND i.proname = p.proname || '_e2e_inner')
  LOOP
    SELECT string_agg(
             CASE WHEN t.type = 'jsonb'::regtype THEN format('public.e2e_decode_jsonb($%s)', t.n)
                  ELSE format('$%s', t.n) END, ', ' ORDER BY t.n)
      INTO calls
      FROM unnest(fn.proargtypes::oid[]) WITH ORDINALITY AS t(type, n);

    EXECUTE format('ALTER FUNCTION public.%I(%s) RENAME TO %I', fn.proname, fn.identity, fn.proname || '_e2e_inner');
    EXECUTE format(
      'CREATE FUNCTION public.%I(%s) RETURNS %s LANGUAGE sql AS %L',
      fn.proname, fn.arguments, fn.result,
      format(CASE WHEN fn.proretset THEN 'SELECT * FROM public.%I(%s)' ELSE 'SELECT public.%I(%s)' END,
             fn.proname || '_e2e_inner', calls));
    RAISE NOTICE 'wrapped %', fn.proname;
  END LOOP;
END
$adapter$;
