-- 002_profile_contacts.sql  (also folded into 001_schema.sql for fresh installs)
--
-- Run once on an EXISTING database, BEFORE deploying the API that serves
-- PATCH /v1/auth/contacts/:id. Safe to re-run. No rows are deleted.
--
-- Where a user already has several primary contacts of one type, the most
-- recently created one stays primary and the others become non-primary.
--
-- Rollback (the older API keeps working with these objects in place):
--   DROP INDEX public.uq_user_contacts_one_primary;
--   DROP FUNCTION public.update_user_contact(uuid, uuid, jsonb);

BEGIN;

-- Block contact writes (not reads) until the index exists.
LOCK TABLE public.user_contacts IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE n integer;
BEGIN
  WITH ranked AS (
    SELECT id, row_number() OVER (PARTITION BY user_id, type ORDER BY created_at DESC, id DESC) AS rn
    FROM public.user_contacts
    WHERE is_primary
  )
  UPDATE public.user_contacts uc SET is_primary = false
  FROM ranked WHERE ranked.id = uc.id AND ranked.rn > 1;
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'Demoted % duplicate primary contact(s)', n;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_contacts_one_primary ON public.user_contacts USING btree (user_id, type) WHERE is_primary;

CREATE OR REPLACE FUNCTION public.replace_user_contacts_atomic(p_user_id uuid, p_types text[], p_contacts jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
DECLARE
    v_result jsonb;
BEGIN
    -- Serialise every contact write for one user (PROF-08).
    PERFORM pg_advisory_xact_lock(hashtextextended('user_contacts:' || p_user_id::text, 0));

    DELETE FROM public.user_contacts
    WHERE user_id = p_user_id
      AND type = ANY(p_types);

    INSERT INTO public.user_contacts (
        user_id, type, value, label, country_code, is_primary
    )
    SELECT
        p_user_id,
        (c->>'type')::text,
        (c->>'value')::text,
        NULLIF(c->>'label', ''),
        NULLIF(c->>'country_code', ''),
        COALESCE((c->>'is_primary')::boolean, false)
    FROM jsonb_array_elements(p_contacts) AS c;

    SELECT COALESCE(jsonb_agg(to_jsonb(uc)), '[]'::jsonb)
    INTO v_result
    FROM public.user_contacts uc
    WHERE uc.user_id = p_user_id
      AND uc.type = ANY(p_types);

    RETURN v_result;
END;
$$;
CREATE OR REPLACE FUNCTION public.upsert_primary_contact(p_user_id uuid, p_type text, p_value text, p_label text, p_country_code text, p_is_primary boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
DECLARE
    v_contact public.user_contacts;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('user_contacts:' || p_user_id::text, 0));

    IF p_is_primary THEN
        UPDATE public.user_contacts
        SET is_primary = false
        WHERE user_id = p_user_id
          AND type = p_type
          AND value <> p_value
          AND is_primary;
    END IF;

    INSERT INTO public.user_contacts (
        user_id, type, value, label, country_code, is_primary
    )
    VALUES (
        p_user_id, p_type, p_value, p_label, p_country_code, p_is_primary
    )
    ON CONFLICT (user_id, type, value)
    DO UPDATE SET
        label        = EXCLUDED.label,
        country_code = EXCLUDED.country_code,
        is_primary   = EXCLUDED.is_primary
    RETURNING * INTO v_contact;

    RETURN to_jsonb(v_contact);
END;
$$;
-- Edit one contact in place (PROF-09). Returns NULL when the contact is not the caller's.
CREATE OR REPLACE FUNCTION public.update_user_contact(p_user_id uuid, p_contact_id uuid, p_changes jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
DECLARE
    v_old     public.user_contacts;
    v_new     public.user_contacts;
    v_type    text;
    v_value   text;
    v_primary boolean;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('user_contacts:' || p_user_id::text, 0));

    SELECT * INTO v_old
    FROM public.user_contacts
    WHERE id = p_contact_id AND user_id = p_user_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    v_type    := COALESCE(p_changes->>'type', v_old.type);
    v_value   := COALESCE(p_changes->>'value', v_old.value);
    v_primary := COALESCE((p_changes->>'is_primary')::boolean, v_old.is_primary);

    IF v_primary THEN
        UPDATE public.user_contacts
        SET is_primary = false
        WHERE user_id = p_user_id AND type = v_type AND id <> p_contact_id AND is_primary;
    END IF;

    UPDATE public.user_contacts
    SET type         = v_type,
        value        = v_value,
        label        = CASE WHEN p_changes ? 'label' THEN NULLIF(p_changes->>'label', '') ELSE v_old.label END,
        country_code = CASE WHEN p_changes ? 'country_code' THEN NULLIF(p_changes->>'country_code', '') ELSE v_old.country_code END,
        is_primary   = v_primary,
        -- A different number or address has not been verified.
        is_verified  = (v_old.is_verified AND v_type = v_old.type AND v_value = v_old.value),
        verified_at  = CASE WHEN v_type = v_old.type AND v_value = v_old.value THEN v_old.verified_at END
    WHERE id = p_contact_id
    RETURNING * INTO v_new;

    RETURN to_jsonb(v_new);
END;
$$;

-- SECURITY DEFINER functions must not be callable with the public anon key.
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) = 3 THEN
    REVOKE ALL ON FUNCTION public.update_user_contact(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.update_user_contact(uuid, uuid, jsonb) TO service_role;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
