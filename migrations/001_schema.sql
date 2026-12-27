-- =====================================================================
-- Kith — Database Schema
-- A shared workspace for families/groups to coordinate money pooling,
-- recurring contributions, tasks, milestones, and notifications.
-- =====================================================================

CREATE SCHEMA IF NOT EXISTS public;

SET default_tablespace = '';
SET default_table_access_method = heap;

-- Generic trigger function: keeps `updated_at` current on row update.
-- Attached to every table below that has an `updated_at` column.
CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- Trigger function: blocks UPDATE/DELETE on audit_log to keep it append-only.
-- Attached to public.audit_log below.
CREATE FUNCTION public.audit_log_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;

-- =====================================================================
-- CORE: users, workspaces, membership
-- =====================================================================

CREATE TABLE public.users (
    id uuid NOT NULL,
    email text NOT NULL,
    full_name text,
    bio text,
    country_of_residence text,
    timezone text DEFAULT 'UTC'::text,
    preferred_language text DEFAULT 'en'::text,
    avatar_url text,
    auth_provider text DEFAULT 'email'::text NOT NULL,
    push_token text,
    push_token_platform text,
    push_enabled boolean DEFAULT false NOT NULL,
    email_digest_enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone,
    deleted_at timestamp with time zone,
    CONSTRAINT users_auth_provider_check CHECK ((auth_provider = ANY (ARRAY['email'::text, 'google'::text, 'apple'::text]))),
    CONSTRAINT users_push_token_platform_check CHECK ((push_token_platform = ANY (ARRAY['web'::text, 'ios'::text, 'android'::text, NULL::text]))),
    CONSTRAINT users_pkey PRIMARY KEY (id),
    CONSTRAINT users_email_key UNIQUE (email)
);

CREATE INDEX idx_users_email ON public.users USING btree (email);

CREATE TRIGGER users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.user_contacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    label text,
    value text NOT NULL,
    country_code text,
    is_primary boolean DEFAULT false NOT NULL,
    is_verified boolean DEFAULT false NOT NULL,
    verified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_contacts_type_check CHECK ((type = ANY (ARRAY['email_secondary'::text, 'whatsapp'::text, 'phone'::text, 'telegram'::text, 'signal'::text, 'instagram'::text, 'facebook'::text, 'twitter'::text, 'linkedin'::text, 'custom'::text]))),
    CONSTRAINT user_contacts_pkey PRIMARY KEY (id),
    CONSTRAINT user_contacts_user_id_type_value_key UNIQUE (user_id, type, value),
    CONSTRAINT user_contacts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE
);

CREATE INDEX idx_user_contacts_user ON public.user_contacts USING btree (user_id);
CREATE UNIQUE INDEX uq_user_contacts_one_primary ON public.user_contacts USING btree (user_id, type) WHERE is_primary;

CREATE TABLE public.workspaces (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    base_currency text DEFAULT 'GBP'::text NOT NULL,
    family_type text DEFAULT 'extended'::text NOT NULL,
    description text,
    avatar_url text,
    bank_details jsonb DEFAULT '{}'::jsonb,
    visibility text DEFAULT 'private'::text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    CONSTRAINT workspaces_family_type_check CHECK ((family_type = ANY (ARRAY['nuclear'::text, 'extended'::text, 'blended'::text, 'community'::text, 'association'::text, 'other'::text]))),
    CONSTRAINT workspaces_visibility_check CHECK ((visibility = ANY (ARRAY['private'::text, 'public'::text]))),
    CONSTRAINT workspaces_pkey PRIMARY KEY (id),
    CONSTRAINT workspaces_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id)
);

CREATE INDEX idx_workspaces_created_by ON public.workspaces USING btree (created_by);

COMMENT ON COLUMN public.workspaces.timezone IS 'IANA timezone used to decide which calendar day it is for cycle open/close, payment-to-cycle linking and overdue checks. Validated by the API.';

CREATE TRIGGER workspaces_updated_at BEFORE UPDATE ON public.workspaces FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.workspace_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid,
    role text DEFAULT 'member'::text NOT NULL,
    display_name text NOT NULL,
    relationship_to_head text,
    relationship_category text DEFAULT 'other'::text,
    date_of_birth date,
    is_proxy boolean DEFAULT false NOT NULL,
    proxy_managed_by uuid,
    admin_notes text,
    invite_status text,
    invited_at timestamp with time zone,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    last_active_at timestamp with time zone,
    contribution_streak_months integer DEFAULT 0,
    last_contribution_date date,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT workspace_members_check CHECK ((((is_proxy = true) AND (user_id IS NULL)) OR (is_proxy = false))),
    CONSTRAINT workspace_members_proxy_not_admin CHECK ((NOT (is_proxy AND (role = 'admin'::text)))),
    CONSTRAINT workspace_members_check1 CHECK (((user_id IS NULL) OR (invite_status = 'accepted'::text) OR (invite_status IS NULL))),
    CONSTRAINT workspace_members_invite_status_check CHECK ((invite_status = ANY (ARRAY[NULL::text, 'pending'::text, 'accepted'::text, 'declined'::text]))),
    CONSTRAINT workspace_members_relationship_category_check CHECK ((relationship_category = ANY (ARRAY['blood'::text, 'marriage'::text, 'in_law'::text, 'friend'::text, 'other'::text]))),
    CONSTRAINT workspace_members_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'member'::text]))),
    CONSTRAINT workspace_members_pkey PRIMARY KEY (id),
    CONSTRAINT workspace_members_workspace_id_user_id_key UNIQUE (workspace_id, user_id),
    CONSTRAINT workspace_members_proxy_managed_by_fkey FOREIGN KEY (proxy_managed_by) REFERENCES public.workspace_members(id),
    CONSTRAINT workspace_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT workspace_members_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

CREATE INDEX idx_workspace_members_proxy ON public.workspace_members USING btree (workspace_id, is_proxy);

CREATE INDEX idx_workspace_members_role ON public.workspace_members USING btree (workspace_id, role);

CREATE INDEX idx_workspace_members_user ON public.workspace_members USING btree (user_id) WHERE (user_id IS NOT NULL);

CREATE INDEX idx_workspace_members_workspace ON public.workspace_members USING btree (workspace_id) WHERE (deleted_at IS NULL);

CREATE TRIGGER workspace_members_updated_at BEFORE UPDATE ON public.workspace_members FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.workspace_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    setting_key text NOT NULL,
    setting_value jsonb,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT workspace_settings_pkey PRIMARY KEY (id),
    CONSTRAINT workspace_settings_workspace_id_setting_key_key UNIQUE (workspace_id, setting_key),
    CONSTRAINT fk_settings_updated_by FOREIGN KEY (updated_by) REFERENCES public.workspace_members(id) ON DELETE SET NULL,
    CONSTRAINT workspace_settings_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

CREATE INDEX idx_workspace_settings_lookup ON public.workspace_settings USING btree (workspace_id, setting_key);

CREATE TRIGGER workspace_settings_updated_at BEFORE UPDATE ON public.workspace_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.invite_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    token text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    used_at timestamp with time zone,
    used_by_user_id uuid,
    CONSTRAINT invite_links_pkey PRIMARY KEY (id),
    CONSTRAINT invite_links_token_key UNIQUE (token),
    CONSTRAINT invite_links_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.workspace_members(id),
    CONSTRAINT invite_links_used_by_user_id_fkey FOREIGN KEY (used_by_user_id) REFERENCES public.users(id),
    CONSTRAINT invite_links_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

CREATE INDEX idx_invite_links_expiry ON public.invite_links USING btree (expires_at);

CREATE INDEX idx_invite_links_workspace ON public.invite_links USING btree (workspace_id);

CREATE UNIQUE INDEX idx_invite_links_token ON public.invite_links USING btree (token);

CREATE TABLE public.groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT groups_pkey PRIMARY KEY (id),
    CONSTRAINT groups_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.workspace_members(id),
    CONSTRAINT groups_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

CREATE INDEX idx_groups_workspace ON public.groups USING btree (workspace_id);

CREATE TABLE public.group_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    group_id uuid NOT NULL,
    workspace_member_id uuid NOT NULL,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    added_by uuid,
    CONSTRAINT group_members_pkey PRIMARY KEY (id),
    CONSTRAINT group_members_group_id_workspace_member_id_key UNIQUE (group_id, workspace_member_id),
    CONSTRAINT group_members_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.workspace_members(id),
    CONSTRAINT group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id) ON DELETE CASCADE,
    CONSTRAINT group_members_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_members(id) ON DELETE CASCADE
);

CREATE INDEX idx_group_members_group ON public.group_members USING btree (group_id);

CREATE INDEX idx_group_members_member ON public.group_members USING btree (workspace_member_id);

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

-- =====================================================================
-- MONEY POOLS: containers, cycles, participants, targets
-- =====================================================================

CREATE TABLE public.containers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    subtitle text,
    description text,
    cover_photos jsonb DEFAULT '[]'::jsonb NOT NULL,
    container_type text NOT NULL,
    enable_money boolean DEFAULT false NOT NULL,
    enable_tasks boolean DEFAULT false NOT NULL,
    event_date date,
    event_type text,
    event_type_category text DEFAULT 'other'::text,
    recurrence_cadence text,
    recurrence_days integer,
    recurrence_start date,
    recurrence_end date,
    carry_forward_unpaid boolean DEFAULT false NOT NULL,
    auto_generate_cycles boolean DEFAULT true NOT NULL,
    budget_target numeric(15,2),
    budget_currency text,
    public_token text,
    public_show_names boolean DEFAULT false NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    outcome_details text,
    outcome_files jsonb DEFAULT '[]'::jsonb NOT NULL,
    converted_from_id uuid,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    deleted_at timestamp with time zone,
    CONSTRAINT containers_container_type_check CHECK ((container_type = ANY (ARRAY['event'::text, 'recurring'::text]))),
    CONSTRAINT containers_event_type_category_check CHECK ((event_type_category = ANY (ARRAY['celebration'::text, 'memorial'::text, 'financial'::text, 'logistical'::text, 'other'::text]))),
    CONSTRAINT containers_recurrence_cadence_check CHECK ((recurrence_cadence = ANY (ARRAY['monthly'::text, 'weekly'::text, 'quarterly'::text, 'yearly'::text, 'custom'::text, NULL::text]))),
    CONSTRAINT containers_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text, 'archived'::text, 'cancelled'::text]))),
    CONSTRAINT containers_pkey PRIMARY KEY (id),
    CONSTRAINT containers_public_token_key UNIQUE (public_token),
    CONSTRAINT containers_converted_from_id_fkey FOREIGN KEY (converted_from_id) REFERENCES public.containers(id),
    CONSTRAINT containers_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.workspace_members(id),
    CONSTRAINT containers_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

CREATE INDEX idx_containers_public_token ON public.containers USING btree (public_token) WHERE (public_token IS NOT NULL);

CREATE INDEX idx_containers_type ON public.containers USING btree (workspace_id, container_type) WHERE (deleted_at IS NULL);

CREATE INDEX idx_containers_workspace ON public.containers USING btree (workspace_id, status) WHERE (deleted_at IS NULL);

CREATE TRIGGER containers_updated_at BEFORE UPDATE ON public.containers FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.container_cycles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    container_id uuid NOT NULL,
    cycle_number integer NOT NULL,
    cycle_start date NOT NULL,
    cycle_end date NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    total_expected numeric(15,2),
    total_collected numeric(15,2) DEFAULT 0,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    CONSTRAINT container_cycles_status_check CHECK ((status = ANY (ARRAY['upcoming'::text, 'open'::text, 'closed'::text, 'skipped'::text]))),
    CONSTRAINT container_cycles_pkey PRIMARY KEY (id),
    CONSTRAINT container_cycles_container_id_cycle_number_key UNIQUE (container_id, cycle_number),
    CONSTRAINT container_cycles_container_id_cycle_start_key UNIQUE (container_id, cycle_start),
    CONSTRAINT container_cycles_container_id_fkey FOREIGN KEY (container_id) REFERENCES public.containers(id) ON DELETE CASCADE
);

CREATE INDEX idx_cycles_container ON public.container_cycles USING btree (container_id, status);

CREATE INDEX idx_cycles_dates ON public.container_cycles USING btree (cycle_start, cycle_end);

CREATE TABLE public.container_participants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    container_id uuid NOT NULL,
    workspace_member_id uuid NOT NULL,
    role text,
    money_enabled boolean DEFAULT false NOT NULL,
    tasks_enabled boolean DEFAULT false NOT NULL,
    notes text,
    exclude_from_public boolean DEFAULT false NOT NULL,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    added_by uuid,
    CONSTRAINT container_participants_pkey PRIMARY KEY (id),
    CONSTRAINT container_participants_container_id_workspace_member_id_key UNIQUE (container_id, workspace_member_id),
    CONSTRAINT container_participants_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.workspace_members(id),
    CONSTRAINT container_participants_container_id_fkey FOREIGN KEY (container_id) REFERENCES public.containers(id) ON DELETE CASCADE,
    CONSTRAINT container_participants_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_members(id)
);

CREATE INDEX idx_participants_container ON public.container_participants USING btree (container_id);

CREATE INDEX idx_participants_member ON public.container_participants USING btree (workspace_member_id);

CREATE TABLE public.contributor_targets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    container_participant_id uuid NOT NULL,
    container_id uuid NOT NULL,
    workspace_member_id uuid NOT NULL,
    cycle_id uuid,
    target_amount numeric(15,2) NOT NULL,
    target_currency text NOT NULL,
    due_date date,
    is_current boolean DEFAULT true NOT NULL,
    superseded_by uuid,
    superseded_at timestamp with time zone,
    set_by uuid NOT NULL,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT contributor_targets_pkey PRIMARY KEY (id),
    CONSTRAINT contributor_targets_container_id_fkey FOREIGN KEY (container_id) REFERENCES public.containers(id),
    CONSTRAINT contributor_targets_container_participant_id_fkey FOREIGN KEY (container_participant_id) REFERENCES public.container_participants(id) ON DELETE CASCADE,
    CONSTRAINT contributor_targets_cycle_id_fkey FOREIGN KEY (cycle_id) REFERENCES public.container_cycles(id),
    CONSTRAINT contributor_targets_set_by_fkey FOREIGN KEY (set_by) REFERENCES public.workspace_members(id),
    CONSTRAINT contributor_targets_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.contributor_targets(id),
    CONSTRAINT contributor_targets_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_members(id)
);

CREATE INDEX idx_targets_container ON public.contributor_targets USING btree (container_id);

CREATE INDEX idx_targets_member ON public.contributor_targets USING btree (workspace_member_id);

CREATE INDEX idx_targets_set_at ON public.contributor_targets USING btree (container_participant_id, set_at DESC);

CREATE INDEX idx_targets_superseded_by ON public.contributor_targets USING btree (superseded_by) WHERE (superseded_by IS NOT NULL);

CREATE UNIQUE INDEX idx_targets_current_cycle ON public.contributor_targets USING btree (container_participant_id, cycle_id) WHERE ((is_current = true) AND (cycle_id IS NOT NULL));

CREATE UNIQUE INDEX idx_targets_current_event ON public.contributor_targets USING btree (container_participant_id) WHERE ((is_current = true) AND (cycle_id IS NULL));

-- Backs cycle_lifecycle.service.js#carryForwardUnpaid via
-- apply_cycle_carry_forward_atomic (defined further below, alongside
-- the other atomic RPCs). Is both the audit trail (how much was
-- carried, from where, into what) and the idempotency guarantee: the
-- unique constraint below means a lifecycle job re-run can never
-- double-apply the same debt.
CREATE TABLE IF NOT EXISTS public.cycle_carry_forwards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    container_id uuid NOT NULL,
    container_participant_id uuid NOT NULL,
    workspace_member_id uuid NOT NULL,
    from_cycle_id uuid NOT NULL,
    to_cycle_id uuid NOT NULL,
    amount numeric(15,2) NOT NULL,
    currency text NOT NULL,
    resulting_target_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    -- Debt later covered by a late-confirmed payment (amount stays the audit record;
    -- amount - released_amount is what is still owed).
    released_amount numeric(15,2) DEFAULT 0 NOT NULL,
    CONSTRAINT cycle_carry_forwards_pkey PRIMARY KEY (id),
    CONSTRAINT cycle_carry_forwards_amount_positive CHECK (amount > 0),
    CONSTRAINT cycle_carry_forwards_container_id_fkey FOREIGN KEY (container_id)
        REFERENCES public.containers(id),
    CONSTRAINT cycle_carry_forwards_participant_id_fkey FOREIGN KEY (container_participant_id)
        REFERENCES public.container_participants(id) ON DELETE CASCADE,
    CONSTRAINT cycle_carry_forwards_member_id_fkey FOREIGN KEY (workspace_member_id)
        REFERENCES public.workspace_members(id),
    CONSTRAINT cycle_carry_forwards_from_cycle_fkey FOREIGN KEY (from_cycle_id)
        REFERENCES public.container_cycles(id),
    CONSTRAINT cycle_carry_forwards_to_cycle_fkey FOREIGN KEY (to_cycle_id)
        REFERENCES public.container_cycles(id),
    CONSTRAINT cycle_carry_forwards_target_fkey FOREIGN KEY (resulting_target_id)
        REFERENCES public.contributor_targets(id),
    -- One carry-forward per participant per source cycle, ever — this
    -- is the idempotency guarantee carryForwardUnpaid() relies on.
    CONSTRAINT cycle_carry_forwards_unique_source UNIQUE (container_participant_id, from_cycle_id)
);

CREATE INDEX IF NOT EXISTS idx_carry_forwards_to_cycle ON public.cycle_carry_forwards USING btree (to_cycle_id);

CREATE TABLE public.pool_cycle_overrides (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    container_id uuid NOT NULL,
    cycle_start date NOT NULL,
    override_type text NOT NULL,
    member_id uuid,
    new_target numeric(15,2),
    new_currency text,
    reason text,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pool_cycle_overrides_override_type_check CHECK ((override_type = ANY (ARRAY['pause_pool'::text, 'skip_member'::text, 'adjust_target'::text]))),
    CONSTRAINT pool_cycle_overrides_pkey PRIMARY KEY (id),
    CONSTRAINT pool_cycle_overrides_container_id_fkey FOREIGN KEY (container_id) REFERENCES public.containers(id) ON DELETE CASCADE,
    CONSTRAINT pool_cycle_overrides_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.workspace_members(id),
    CONSTRAINT pool_cycle_overrides_member_id_fkey FOREIGN KEY (member_id) REFERENCES public.workspace_members(id)
);

CREATE INDEX idx_overrides_container ON public.pool_cycle_overrides USING btree (container_id);

-- =====================================================================
-- TASKS & MILESTONES
-- =====================================================================

CREATE TABLE public.container_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    container_id uuid NOT NULL,
    title text NOT NULL,
    description text,
    assigned_to uuid,
    due_date date,
    status text DEFAULT 'pending'::text NOT NULL,
    completed_at timestamp with time zone,
    completed_by uuid,
    completion_note text,
    proofs jsonb DEFAULT '[]'::jsonb NOT NULL,
    sort_order integer DEFAULT 0,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    admin_confirmed_at timestamp with time zone,
    admin_confirmed_by uuid,
    admin_note text,
    CONSTRAINT container_tasks_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'in_progress'::text, 'completed'::text, 'overdue'::text, 'cancelled'::text]))),
    CONSTRAINT container_tasks_pkey PRIMARY KEY (id),
    CONSTRAINT container_tasks_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.workspace_members(id),
    CONSTRAINT container_tasks_completed_by_fkey FOREIGN KEY (completed_by) REFERENCES public.workspace_members(id),
    CONSTRAINT container_tasks_container_id_fkey FOREIGN KEY (container_id) REFERENCES public.containers(id) ON DELETE CASCADE,
    CONSTRAINT container_tasks_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.workspace_members(id)
);

CREATE INDEX idx_tasks_assigned ON public.container_tasks USING btree (assigned_to) WHERE (deleted_at IS NULL);

CREATE INDEX idx_tasks_container ON public.container_tasks USING btree (container_id) WHERE (deleted_at IS NULL);

CREATE INDEX idx_tasks_status ON public.container_tasks USING btree (container_id, status) WHERE (deleted_at IS NULL);

CREATE TRIGGER tasks_updated_at BEFORE UPDATE ON public.container_tasks FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.milestones (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    title text NOT NULL,
    milestone_date date NOT NULL,
    description text,
    photos jsonb DEFAULT '[]'::jsonb NOT NULL,
    milestone_type text DEFAULT 'custom'::text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT milestones_milestone_type_check CHECK ((milestone_type = ANY (ARRAY['birth'::text, 'graduation'::text, 'wedding'::text, 'death'::text, 'migration'::text, 'achievement'::text, 'custom'::text]))),
    CONSTRAINT milestones_pkey PRIMARY KEY (id),
    CONSTRAINT milestones_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.workspace_members(id),
    CONSTRAINT milestones_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

CREATE INDEX idx_milestones_workspace ON public.milestones USING btree (workspace_id, milestone_date DESC) WHERE (deleted_at IS NULL);

CREATE TRIGGER milestones_updated_at BEFORE UPDATE ON public.milestones FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- =====================================================================
-- LEDGER & DISPUTES
-- =====================================================================

CREATE TABLE public.ledger_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    container_id uuid NOT NULL,
    cycle_id uuid,
    entry_type text NOT NULL,
    contributor_id uuid,
    original_amount numeric(15,2) NOT NULL,
    original_currency text NOT NULL,
    is_crypto boolean DEFAULT false NOT NULL,
    base_amount numeric(15,2) NOT NULL,
    payment_method text,
    proofs jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    corrects_entry_id uuid,
    note text,
    recorded_by uuid,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    confirmed_at timestamp with time zone,
    confirmed_by uuid,
    idempotency_key text,
    CONSTRAINT ledger_entries_entry_type_check CHECK ((entry_type = ANY (ARRAY['contribution'::text, 'expense'::text, 'correction'::text, 'reversal'::text, 'carry_forward'::text]))),
    CONSTRAINT ledger_entries_payment_method_check CHECK ((payment_method = ANY (ARRAY['cash'::text, 'bank_transfer'::text, 'mobile_money'::text, 'crypto'::text, 'other'::text, NULL::text]))),
    CONSTRAINT ledger_entries_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'proof_uploaded'::text, 'confirmed'::text, 'disputed'::text, 'resolved'::text, 'reversed'::text]))),
    CONSTRAINT ledger_entries_pkey PRIMARY KEY (id),
    CONSTRAINT ledger_entries_idempotency_key_key UNIQUE (idempotency_key),
    CONSTRAINT ledger_entries_confirmed_by_fkey FOREIGN KEY (confirmed_by) REFERENCES public.workspace_members(id),
    CONSTRAINT ledger_entries_container_id_fkey FOREIGN KEY (container_id) REFERENCES public.containers(id),
    CONSTRAINT ledger_entries_contributor_id_fkey FOREIGN KEY (contributor_id) REFERENCES public.workspace_members(id),
    CONSTRAINT ledger_entries_corrects_entry_id_fkey FOREIGN KEY (corrects_entry_id) REFERENCES public.ledger_entries(id),
    CONSTRAINT ledger_entries_cycle_id_fkey FOREIGN KEY (cycle_id) REFERENCES public.container_cycles(id),
    CONSTRAINT ledger_entries_recorded_by_fkey FOREIGN KEY (recorded_by) REFERENCES public.workspace_members(id),
    CONSTRAINT ledger_entries_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
);

CREATE INDEX idx_ledger_contributor ON public.ledger_entries USING btree (contributor_id);

CREATE INDEX idx_ledger_corrects_entry ON public.ledger_entries USING btree (corrects_entry_id) WHERE (corrects_entry_id IS NOT NULL);

CREATE INDEX idx_ledger_cycle ON public.ledger_entries USING btree (cycle_id) WHERE (cycle_id IS NOT NULL);

CREATE INDEX idx_ledger_recorded_at ON public.ledger_entries USING btree (recorded_at DESC);

CREATE INDEX idx_ledger_status ON public.ledger_entries USING btree (status);

CREATE INDEX idx_ledger_workspace_container ON public.ledger_entries USING btree (workspace_id, container_id);

-- Lock confirmed/disputed/resolved ledger entries at the DB level.
-- ledger.service.js already refuses to touch an entry once it leaves
-- 'pending'/'proof_uploaded' (updateEntry/deleteEntry) — this adds the
-- same rule as a trigger, so it holds even for anything with the
-- service-role key, not just requests that go through the app layer.
CREATE OR REPLACE FUNCTION public.enforce_ledger_entry_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status NOT IN ('confirmed', 'disputed', 'resolved') THEN
    RETURN NEW; -- pending / proof_uploaded entries remain freely editable
  END IF;

  -- Once locked, `status` may only move through a whitelisted
  -- transition, matching what raise_dispute_atomic and
  -- resolve_dispute_atomic actually do. A pending -> disputed move
  -- never reaches this branch: it's covered by the early RETURN NEW
  -- above, since OLD.status = 'pending' isn't in the locked list.
  -- Extend this list if a future 'reversed' flow is built.
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
      (OLD.status = 'confirmed' AND NEW.status = 'disputed') OR
      (OLD.status = 'disputed'  AND NEW.status = 'resolved')
    ) THEN
      RAISE EXCEPTION 'ledger_entries: % -> % is not an allowed status transition for entry % (currently %)',
        OLD.status, NEW.status, OLD.id, OLD.status;
    END IF;
  END IF;

  -- Every other column is frozen once confirmed. `proofs` is excluded:
  -- ledger.service.js confirmProof/deleteProof both write to `proofs`
  -- on a possibly-locked entry (deleteProof lets an admin remove a
  -- proof from a confirmed entry). `status` is handled above.
  IF (to_jsonb(NEW) - 'status' - 'proofs') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'proofs') THEN
    RAISE EXCEPTION 'ledger_entries: entry % is locked (status=%) — only its status (via an allowed transition) and proofs may change. Use a correction (corrects_entry_id) to adjust a confirmed entry instead.',
      OLD.id, OLD.status;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ledger_entries_lock_confirmed BEFORE UPDATE ON public.ledger_entries FOR EACH ROW EXECUTE FUNCTION public.enforce_ledger_entry_immutability();

CREATE OR REPLACE FUNCTION public.prevent_locked_ledger_entry_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('confirmed', 'disputed', 'resolved') THEN
    RAISE EXCEPTION 'ledger_entries: entry % cannot be deleted once confirmed (status=%). Use a correction instead.',
      OLD.id, OLD.status;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER trg_ledger_entries_prevent_locked_delete BEFORE DELETE ON public.ledger_entries FOR EACH ROW EXECUTE FUNCTION public.prevent_locked_ledger_entry_delete();

CREATE TABLE public.disputes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    ledger_entry_id uuid NOT NULL,
    raised_by uuid NOT NULL,
    reason text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    resolution_note text,
    resolved_by uuid,
    raised_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    notes jsonb DEFAULT '[]'::jsonb NOT NULL,
    outcome text,
    CONSTRAINT disputes_outcome_check CHECK (outcome IS NULL OR outcome IN ('payment_valid', 'payment_invalid')),
    CONSTRAINT disputes_open_no_outcome_check CHECK (status <> 'open' OR outcome IS NULL),
    CONSTRAINT disputes_status_check CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text]))),
    CONSTRAINT disputes_pkey PRIMARY KEY (id),
    CONSTRAINT disputes_ledger_entry_id_fkey FOREIGN KEY (ledger_entry_id) REFERENCES public.ledger_entries(id),
    CONSTRAINT disputes_raised_by_fkey FOREIGN KEY (raised_by) REFERENCES public.workspace_members(id),
    CONSTRAINT disputes_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.workspace_members(id),
    CONSTRAINT disputes_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
);

CREATE INDEX idx_disputes_entry ON public.disputes USING btree (ledger_entry_id);

CREATE INDEX idx_disputes_workspace ON public.disputes USING btree (workspace_id, status);

CREATE INDEX idx_disputes_raised_by ON public.disputes USING btree (workspace_id, raised_by, raised_at DESC);

CREATE UNIQUE INDEX idx_disputes_one_open_per_entry ON public.disputes USING btree (ledger_entry_id) WHERE (status = 'open'::text);

-- =====================================================================
-- NOTIFICATIONS
-- =====================================================================

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid,
    recipient_id uuid NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    body text,
    reference_type text,
    reference_id uuid,
    is_read boolean DEFAULT false NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    dedup_key text,
    CONSTRAINT notifications_reference_type_check CHECK ((reference_type = ANY (ARRAY['container'::text, 'ledger_entry'::text, 'dispute'::text, 'task'::text, 'milestone'::text, 'member'::text, NULL::text]))),
    CONSTRAINT notifications_pkey PRIMARY KEY (id),
    CONSTRAINT notifications_dedup_key_key UNIQUE (dedup_key),
    CONSTRAINT notifications_recipient_id_fkey FOREIGN KEY (recipient_id) REFERENCES public.workspace_members(id) ON DELETE CASCADE,
    CONSTRAINT notifications_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

CREATE INDEX idx_notifications_recipient ON public.notifications USING btree (recipient_id, is_read);

CREATE INDEX idx_notifications_workspace ON public.notifications USING btree (workspace_id, created_at DESC);
-- Supports the notification retention scan (same as migration 002).
CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON public.notifications USING btree (created_at);

CREATE TABLE public.notification_deliveries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    notification_id uuid NOT NULL,
    channel text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    retry_count integer DEFAULT 0 NOT NULL,
    last_attempt_at timestamp with time zone,
    delivered_at timestamp with time zone,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notification_deliveries_channel_check CHECK ((channel = ANY (ARRAY['in_app'::text, 'push'::text, 'email'::text]))),
    CONSTRAINT notification_deliveries_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'delivered'::text, 'failed'::text, 'skipped'::text]))),
    CONSTRAINT notification_deliveries_pkey PRIMARY KEY (id),
    CONSTRAINT notification_deliveries_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES public.notifications(id) ON DELETE CASCADE
);

CREATE INDEX idx_notification_deliveries_status ON public.notification_deliveries USING btree (status, retry_count) WHERE (status = ANY (ARRAY['pending'::text, 'failed'::text]));

-- =====================================================================
-- AUDIT & PROXY MANAGEMENT
-- =====================================================================

CREATE TABLE public.audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid,
    actor_user_id uuid,
    actor_member_id uuid,
    action text NOT NULL,
    target_type text,
    target_id uuid,
    metadata jsonb,
    ip_address inet,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT audit_log_pkey PRIMARY KEY (id),
    CONSTRAINT audit_log_actor_member_id_fkey FOREIGN KEY (actor_member_id) REFERENCES public.workspace_members(id),
    CONSTRAINT audit_log_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES public.users(id),
    CONSTRAINT audit_log_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
);

CREATE INDEX idx_audit_actor ON public.audit_log USING btree (actor_user_id, created_at DESC);

CREATE INDEX idx_audit_workspace ON public.audit_log USING btree (workspace_id, created_at DESC);

CREATE TRIGGER audit_log_no_update_delete BEFORE DELETE OR UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.audit_log_append_only();

CREATE TABLE public.member_profile_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_member_id uuid NOT NULL,
    changed_by uuid NOT NULL,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    field_name text NOT NULL,
    old_value text,
    new_value text,
    change_source text NOT NULL,
    CONSTRAINT member_profile_audit_change_source_check CHECK ((change_source = ANY (ARRAY['admin'::text, 'member'::text]))),
    CONSTRAINT member_profile_audit_pkey PRIMARY KEY (id),
    CONSTRAINT member_profile_audit_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES public.workspace_members(id),
    CONSTRAINT member_profile_audit_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_members(id) ON DELETE CASCADE
);

CREATE INDEX idx_profile_audit_member ON public.member_profile_audit USING btree (workspace_member_id);

CREATE INDEX idx_profile_audit_time ON public.member_profile_audit USING btree (changed_at DESC);

CREATE TABLE public.proxy_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    proxy_member_id uuid NOT NULL,
    managed_by_id uuid NOT NULL,
    action_type text NOT NULL,
    target_id uuid,
    action_details jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT proxy_actions_pkey PRIMARY KEY (id),
    CONSTRAINT proxy_actions_managed_by_id_fkey FOREIGN KEY (managed_by_id) REFERENCES public.workspace_members(id),
    CONSTRAINT proxy_actions_proxy_member_id_fkey FOREIGN KEY (proxy_member_id) REFERENCES public.workspace_members(id),
    CONSTRAINT proxy_actions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
);

CREATE INDEX idx_proxy_actions_manager ON public.proxy_actions USING btree (managed_by_id);

CREATE INDEX idx_proxy_actions_proxy ON public.proxy_actions USING btree (proxy_member_id);

-- =====================================================================
-- FUNCTIONS: atomic/transactional operations used by the application
-- (update_updated_at_column() is defined near the top, since it's
-- attached to nearly every table)
-- =====================================================================

CREATE FUNCTION public.create_workspace_with_admin(p_name text, p_base_currency text, p_family_type text, p_description text, p_user_id uuid) RETURNS json
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
            DECLARE
              v_workspace_id UUID;
                v_user_full_name TEXT;
                  v_result JSON;
                  BEGIN
                    -- Get user's full name
                      SELECT COALESCE(full_name, 'Admin') INTO v_user_full_name
                        FROM users
                          WHERE id = p_user_id;

                            -- Step 1: Create workspace
                              INSERT INTO workspaces (
                                  name,
                                      base_currency,
                                          family_type,
                                              description,
                                                  created_by
                                                    )
                                                      VALUES (
                                                          p_name,
                                                              p_base_currency,
                                                                  p_family_type,
                                                                      p_description,
                                                                          p_user_id
                                                                            )
                                                                              RETURNING id INTO v_workspace_id;

                                                                                -- Step 2: Add creator as admin member
                                                                                  INSERT INTO workspace_members (
                                                                                      workspace_id,
                                                                                          user_id,
                                                                                              role,
                                                                                                  display_name,
                                                                                                      invite_status
                                                                                                        )
                                                                                                          VALUES (
                                                                                                              v_workspace_id,
                                                                                                                  p_user_id,
                                                                                                                      'admin',
                                                                                                                          v_user_full_name,
                                                                                                                              'accepted'
                                                                                                                                );

                                                                                                                                  -- Step 3: Seed default settings
                                                                                                                                    INSERT INTO workspace_settings (
                                                                                                                                        workspace_id,
                                                                                                                                            setting_key,
                                                                                                                                                setting_value
                                                                                                                                                  )
                                                                                                                                                    VALUES 
                                                                                                                                                      (
                                                                                                                                                          v_workspace_id,
                                                                                                                                                              'notification_prefs',
                                                                                                                                                                  jsonb_build_object(
                                                                                                                                                                        'reminder_days_before', ARRAY[3, 1],
                                                                                                                                                                              'overdue_notify_after_days', ARRAY[3, 7],
                                                                                                                                                                                    'weekly_digest_enabled', true
                                                                                                                                                                                        )
                                                                                                                                                                                          ),
                                                                                                                                                                                            (
                                                                                                                                                                                                v_workspace_id,
                                                                                                                                                                                                    'reminder_templates',
                                                                                                                                                                                                        jsonb_build_object(
                                                                                                                                                                                                              'due_soon', 'Hi {name}, just a reminder about your contribution for {event_name}: {target_amount} {currency} due {due_date}.',
                                                                                                                                                                                                                    'overdue', 'Hi {name}, your contribution for {event_name} is now overdue.'
                                                                                                                                                                                                                        )
                                                                                                                                                                                                                          ),
                                                                                                                                                                                                                            (
                                                                                                                                                                                                                                v_workspace_id,
                                                                                                                                                                                                                                    'invite_message',
                                                                                                                                                                                                                                        jsonb_build_object(
                                                                                                                                                                                                                                              'template', 'Join our family on Kith: {invite_link}'
                                                                                                                                                                                                                                                  )
                                                                                                                                                                                                                                                    );

                                                                                                                                                                                                                                                      -- Step 4: Return the created workspace and member info
                                                                                                                                                                                                                                                        SELECT jsonb_build_object(
                                                                                                                                                                                                                                                            'workspace', row_to_json(w),
                                                                                                                                                                                                                                                                'member', row_to_json(m)
                                                                                                                                                                                                                                                                  )
                                                                                                                                                                                                                                                                    INTO v_result
                                                                                                                                                                                                                                                                      FROM workspaces w
                                                                                                                                                                                                                                                                        CROSS JOIN workspace_members m
                                                                                                                                                                                                                                                                          WHERE w.id = v_workspace_id 
                                                                                                                                                                                                                                                                              AND m.workspace_id = v_workspace_id 
                                                                                                                                                                                                                                                                                  AND m.user_id = p_user_id;

                                                                                                                                                                                                                                                                                    RETURN v_result;
                                                                                                                                                                                                                                                                                      
                                                                                                                                                                                                                                                                                      EXCEPTION
                                                                                                                                                                                                                                                                                        WHEN OTHERS THEN
                                                                                                                                                                                                                                                                                            -- Any error rolls back the entire transaction automatically
                                                                                                                                                                                                                                                                                                RAISE EXCEPTION 'Failed to create workspace: %', SQLERRM;
                                                                                                                                                                                                                                                                                                END;
                                                                                                                                                                                                                                                                                                $$;

CREATE FUNCTION public.convert_event_to_recurring_atomic(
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

CREATE FUNCTION public.create_ledger_entry_checked(p_workspace_id uuid, p_container_id uuid, p_cycle_id uuid, p_entry_type text, p_contributor_id uuid, p_original_amount numeric, p_original_currency text, p_base_amount numeric, p_payment_method text, p_note text, p_is_crypto boolean, p_status text, p_recorded_by uuid, p_confirmed_at timestamp with time zone, p_confirmed_by uuid, p_dup_window interval, p_force boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
                                                                            DECLARE
                                                                                v_dup   public.ledger_entries;
                                                                                    v_entry public.ledger_entries;
                                                                                    BEGIN
                                                                                        -- Serialize concurrent calls for the same (container, contributor) pair.
                                                                                            -- hashtextextended gives a well-distributed 64-bit key from the two
                                                                                                -- uuids; released automatically when this transaction ends.
                                                                                                    PERFORM pg_advisory_xact_lock(
                                                                                                            hashtextextended(p_container_id::text || ':' || p_contributor_id::text, 0)
                                                                                                                );

                                                                                                                    IF NOT p_force THEN
                                                                                                                            SELECT * INTO v_dup
                                                                                                                                    FROM public.ledger_entries
                                                                                                                                            WHERE container_id = p_container_id
                                                                                                                                                      AND contributor_id = p_contributor_id
                                                                                                                                                                AND original_amount = p_original_amount
                                                                                                                                                                          AND recorded_at >= (now() - p_dup_window)
                                                                                                                                                                                  LIMIT 1;

                                                                                                                                                                                          IF v_dup.id IS NOT NULL THEN
                                                                                                                                                                                                      RETURN jsonb_build_object('duplicate', true, 'existing_entry_id', v_dup.id);
                                                                                                                                                                                                              END IF;
                                                                                                                                                                                                                  END IF;

                                                                                                                                                                                                                      INSERT INTO public.ledger_entries (
                                                                                                                                                                                                                              workspace_id, container_id, cycle_id, entry_type, contributor_id,
                                                                                                                                                                                                                                      original_amount, original_currency, base_amount, payment_method,
                                                                                                                                                                                                                                              note, is_crypto, status, recorded_by, confirmed_at, confirmed_by
                                                                                                                                                                                                                                                  )
                                                                                                                                                                                                                                                      VALUES (
                                                                                                                                                                                                                                                              p_workspace_id, p_container_id, p_cycle_id, p_entry_type, p_contributor_id,
                                                                                                                                                                                                                                                                      p_original_amount, p_original_currency, p_base_amount, p_payment_method,
                                                                                                                                                                                                                                                                              p_note, p_is_crypto, p_status, p_recorded_by, p_confirmed_at, p_confirmed_by
                                                                                                                                                                                                                                                                                  )
                                                                                                                                                                                                                                                                                      RETURNING * INTO v_entry;

                                                                                                                                                                                                                                                                                          RETURN jsonb_build_object('duplicate', false, 'entry', to_jsonb(v_entry));
                                                                                                                                                                                                                                                                                          EXCEPTION
                                                                                                                                                                                                                                                                                              WHEN OTHERS THEN
                                                                                                                                                                                                                                                                                                      RAISE EXCEPTION 'Failed to create ledger entry: %', SQLERRM;
                                                                                                                                                                                                                                                                                                      END;
                                                                                                                                                                                                                                                                                                      $$;

CREATE FUNCTION public.set_contributor_target_atomic(
  p_container_participant_id uuid, p_container_id uuid, p_workspace_member_id uuid,
  p_target_amount numeric, p_target_currency text, p_due_date date, p_set_by uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_previous    public.contributor_targets;
  v_new         public.contributor_targets;
  v_attempts    int := 0;
  v_max_retries CONSTANT int := 5;
BEGIN
  LOOP
    v_attempts := v_attempts + 1;

    -- Lock and supersede the current event-level target (cycle_id IS NULL).
    SELECT * INTO v_previous
    FROM public.contributor_targets
    WHERE container_participant_id = p_container_participant_id
      AND cycle_id IS NULL
      AND is_current = true
    FOR UPDATE;

    BEGIN
      IF v_previous.id IS NOT NULL THEN
        UPDATE public.contributor_targets
        SET is_current = false, superseded_at = now()
        WHERE id = v_previous.id;
      END IF;

      INSERT INTO public.contributor_targets (
        container_participant_id, container_id, workspace_member_id,
        cycle_id, target_amount, target_currency, due_date, is_current, set_by
      ) VALUES (
        p_container_participant_id, p_container_id, p_workspace_member_id,
        NULL, p_target_amount, p_target_currency, p_due_date, true, p_set_by
      ) RETURNING * INTO v_new;

      EXIT;
    EXCEPTION
      WHEN unique_violation THEN
        -- Lost a race with a concurrent target write; retry against the winner's row.
        IF v_attempts >= v_max_retries THEN
          RAISE EXCEPTION 'set_contributor_target_atomic: exceeded % retries resolving concurrent target update for participant %',
            v_max_retries, p_container_participant_id;
        END IF;
    END;
  END LOOP;

  IF v_previous.id IS NOT NULL THEN
    UPDATE public.contributor_targets SET superseded_by = v_new.id WHERE id = v_previous.id;
    v_previous.superseded_by := v_new.id;
  END IF;

  -- EP-07: bring the participant's UPCOMING cycles in line (open and closed cycles keep
  -- the amount members were billed). No-op for events, which have no cycles.
  PERFORM public.resync_upcoming_cycle_targets(p_container_participant_id, p_set_by);

  RETURN jsonb_build_object(
    'new_target',      to_jsonb(v_new),
    'previous_target', CASE WHEN v_previous.id IS NULL THEN NULL ELSE to_jsonb(v_previous) END
  );
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'Failed to set contributor target: %', SQLERRM;
END;
$$;

-- Called by cycle_lifecycle.service.js#carryForwardUnpaid with exactly
-- these parameters. Supersedes (not mutates) the participant's current
-- target for the destination cycle, same pattern as
-- set_contributor_target_atomic above. Idempotent: a second call for
-- the same (participant, from_cycle) is a guaranteed no-op via the
-- cycle_carry_forwards unique constraint — carryForwardUnpaid() checks
-- the returned `applied` flag and skips its notification when false.
CREATE OR REPLACE FUNCTION public.apply_cycle_carry_forward_atomic(p_container_participant_id uuid, p_container_id uuid, p_workspace_member_id uuid, p_from_cycle_id uuid, p_to_cycle_id uuid, p_amount numeric, p_currency text, p_due_date date, p_set_by uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
    v_carry_id   uuid;
    v_previous   public.contributor_targets;
    v_new        public.contributor_targets;
    v_new_amount numeric;
BEGIN
    INSERT INTO public.cycle_carry_forwards (
        container_id, container_participant_id, workspace_member_id,
        from_cycle_id, to_cycle_id, amount, currency
    )
    VALUES (
        p_container_id, p_container_participant_id, p_workspace_member_id,
        p_from_cycle_id, p_to_cycle_id, p_amount, p_currency
    )
    ON CONFLICT (container_participant_id, from_cycle_id) DO NOTHING
    RETURNING id INTO v_carry_id;

    IF v_carry_id IS NULL THEN
        RETURN jsonb_build_object('applied', false, 'reason', 'already_applied');
    END IF;

    SELECT * INTO v_previous
    FROM public.contributor_targets
    WHERE container_participant_id = p_container_participant_id
      AND cycle_id = p_to_cycle_id
      AND is_current = true
    FOR UPDATE;

    IF v_previous.id IS NOT NULL THEN
        IF v_previous.target_currency IS DISTINCT FROM p_currency THEN
            RAISE EXCEPTION 'Cannot carry forward a % debt into a % target for participant % — cross-currency carry-forward is not supported',
                p_currency, v_previous.target_currency, p_container_participant_id;
        END IF;

        v_new_amount := v_previous.target_amount + p_amount;

        UPDATE public.contributor_targets
        SET is_current    = false,
            superseded_at = now()
        WHERE id = v_previous.id;
    ELSE
        v_new_amount := p_amount;
    END IF;

    INSERT INTO public.contributor_targets (
        container_participant_id, container_id, workspace_member_id,
        cycle_id, target_amount, target_currency, due_date,
        is_current, set_by
    )
    VALUES (
        p_container_participant_id, p_container_id, p_workspace_member_id,
        p_to_cycle_id, v_new_amount, p_currency, p_due_date,
        true, p_set_by
    )
    RETURNING * INTO v_new;

    IF v_previous.id IS NOT NULL THEN
        UPDATE public.contributor_targets SET superseded_by = v_new.id WHERE id = v_previous.id;
    END IF;

    UPDATE public.cycle_carry_forwards SET resulting_target_id = v_new.id WHERE id = v_carry_id;

    RETURN jsonb_build_object(
        'applied',        true,
        'carried_amount', p_amount,
        'new_target',     to_jsonb(v_new)
    );
EXCEPTION
    WHEN OTHERS THEN
        RAISE EXCEPTION 'Failed to apply cycle carry-forward: %', SQLERRM;
END;
$$;

-- Disputes are a record: integrity rules live in the database (audit F12).
CREATE FUNCTION public.enforce_dispute_integrity() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path = public, pg_temp
    AS $$
DECLARE
  v_old_count int;
  v_new_count int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DISPUTE_IMMUTABLE: disputes are permanent records and cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.outcome IS NOT NULL OR NEW.resolution_note IS NOT NULL
       OR NEW.resolved_by IS NOT NULL OR NEW.resolved_at IS NOT NULL OR NEW.notes <> '[]'::jsonb THEN
      RAISE EXCEPTION 'DISPUTE_MUST_START_OPEN';
    END IF;
    IF length(btrim(NEW.reason, E' \t\r\n')) < 5 THEN
      RAISE EXCEPTION 'DISPUTE_REASON_TOO_SHORT';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.ledger_entries e
                    WHERE e.id = NEW.ledger_entry_id AND e.workspace_id = NEW.workspace_id)
       OR NOT EXISTS (SELECT 1 FROM public.workspace_members m
                       WHERE m.id = NEW.raised_by AND m.workspace_id = NEW.workspace_id) THEN
      RAISE EXCEPTION 'DISPUTE_WORKSPACE_MISMATCH';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF OLD.status <> 'open' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'DISPUTE_IMMUTABLE: a resolved dispute cannot be changed';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.workspace_id, NEW.ledger_entry_id, NEW.raised_by, NEW.reason, NEW.raised_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.workspace_id, OLD.ledger_entry_id, OLD.raised_by, OLD.reason, OLD.raised_at) THEN
    RAISE EXCEPTION 'DISPUTE_IMMUTABLE: who raised a dispute, about what and why cannot be changed';
  END IF;

  -- The conversation is append-only.
  IF NEW.notes IS DISTINCT FROM OLD.notes THEN
    IF NEW.status <> 'open' OR jsonb_typeof(NEW.notes) <> 'array' THEN
      RAISE EXCEPTION 'DISPUTE_IMMUTABLE: notes can only be appended while a dispute is open';
    END IF;
    v_old_count := jsonb_array_length(OLD.notes);
    v_new_count := jsonb_array_length(NEW.notes);
    IF v_new_count < v_old_count OR (
         SELECT COALESCE(jsonb_agg(n.value ORDER BY n.ordinality), '[]'::jsonb)
           FROM jsonb_array_elements(NEW.notes) WITH ORDINALITY AS n
          WHERE n.ordinality <= v_old_count
       ) <> OLD.notes THEN
      RAISE EXCEPTION 'DISPUTE_IMMUTABLE: existing notes cannot be edited or removed';
    END IF;
    IF v_new_count > v_old_count AND v_new_count > 200 THEN
      RAISE EXCEPTION 'NOTE_LIMIT_REACHED';
    END IF;
  END IF;

  IF NEW.status = 'open' THEN
    IF ROW(NEW.outcome, NEW.resolution_note, NEW.resolved_by, NEW.resolved_at)
       IS DISTINCT FROM ROW(OLD.outcome, OLD.resolution_note, OLD.resolved_by, OLD.resolved_at) THEN
      RAISE EXCEPTION 'DISPUTE_IMMUTABLE: resolution fields are set only when a dispute is resolved';
    END IF;
    RETURN NEW;
  END IF;

  -- open -> resolved: the decision must be complete.
  IF NEW.outcome IS NULL THEN
    RAISE EXCEPTION 'DISPUTE_OUTCOME_REQUIRED';
  END IF;
  IF NEW.resolved_by IS NULL OR NEW.resolved_at IS NULL
     OR NEW.resolution_note IS NULL OR length(btrim(NEW.resolution_note, E' \t\r\n')) < 10 THEN
    RAISE EXCEPTION 'DISPUTE_RESOLUTION_INCOMPLETE';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_disputes_integrity_insert BEFORE INSERT ON public.disputes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_dispute_integrity();

CREATE TRIGGER trg_disputes_integrity_change BEFORE UPDATE OR DELETE ON public.disputes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_dispute_integrity();

-- Raise: confirmed entries only, the same rule dispute.service.js applies.
CREATE FUNCTION public.raise_dispute_atomic(p_workspace_id uuid, p_ledger_entry_id uuid, p_raised_by uuid, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
DECLARE
  v_entry   public.ledger_entries;
  v_dispute public.disputes;
BEGIN
  SELECT * INTO v_entry FROM public.ledger_entries
   WHERE id = p_ledger_entry_id AND workspace_id = p_workspace_id
     FOR UPDATE;

  IF v_entry.id IS NULL THEN RAISE EXCEPTION 'ENTRY_NOT_FOUND'; END IF;
  IF v_entry.status <> 'confirmed' THEN RAISE EXCEPTION 'ENTRY_NOT_DISPUTABLE'; END IF;
  IF EXISTS (SELECT 1 FROM public.disputes WHERE ledger_entry_id = p_ledger_entry_id AND status = 'open') THEN
    RAISE EXCEPTION 'DISPUTE_ALREADY_OPEN';
  END IF;

  INSERT INTO public.disputes (workspace_id, ledger_entry_id, raised_by, reason, status)
  VALUES (p_workspace_id, p_ledger_entry_id, p_raised_by, p_reason, 'open')
  RETURNING * INTO v_dispute;

  UPDATE public.ledger_entries SET status = 'disputed' WHERE id = p_ledger_entry_id;

  RETURN to_jsonb(v_dispute);
END;
$$;

-- Legacy: cannot record an outcome, so trg_disputes_integrity_change now refuses
-- it. The application calls resolve_dispute_with_outcome_atomic.
CREATE FUNCTION public.resolve_dispute_atomic(p_dispute_id uuid, p_resolution_note text, p_resolved_by uuid, p_resolved_at timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
    v_dispute public.disputes;
BEGIN
    UPDATE public.disputes
    SET status          = 'resolved',
        resolution_note = p_resolution_note,
        resolved_by     = p_resolved_by,
        resolved_at     = p_resolved_at
    WHERE id = p_dispute_id
      AND status = 'open'
    RETURNING * INTO v_dispute;

    IF v_dispute.id IS NULL THEN
        RAISE EXCEPTION 'Dispute % not found or already resolved', p_dispute_id;
    END IF;

    UPDATE public.ledger_entries
    SET status = 'resolved'
    WHERE id = v_dispute.ledger_entry_id
      AND status = 'disputed';

    RETURN to_jsonb(v_dispute);
EXCEPTION
    WHEN OTHERS THEN
        RAISE EXCEPTION 'Failed to resolve dispute: %', SQLERRM;
END;
$$;

-- One locked, atomic note append (audit F02 / F09).
CREATE FUNCTION public.add_dispute_note_atomic(p_workspace_id uuid, p_dispute_id uuid, p_author_id uuid, p_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
DECLARE
  v_dispute public.disputes;
  v_role    text;
  v_note    text := btrim(p_note, E' \t\r\n');
BEGIN
  IF v_note IS NULL OR length(v_note) < 1 OR length(v_note) > 1000 THEN
    RAISE EXCEPTION 'INVALID_NOTE';
  END IF;

  -- The row lock serialises concurrent notes with each other and with resolution.
  SELECT * INTO v_dispute FROM public.disputes
   WHERE id = p_dispute_id AND workspace_id = p_workspace_id
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DISPUTE_NOT_FOUND'; END IF;

  SELECT role INTO v_role FROM public.workspace_members
   WHERE id = p_author_id AND workspace_id = p_workspace_id AND is_active AND deleted_at IS NULL;
  IF v_role IS NULL OR (v_role <> 'admin' AND v_dispute.raised_by <> p_author_id) THEN
    RAISE EXCEPTION 'NOT_A_PARTICIPANT';
  END IF;

  IF v_dispute.status <> 'open' THEN RAISE EXCEPTION 'DISPUTE_NOT_OPEN'; END IF;
  IF jsonb_array_length(v_dispute.notes) >= 200 THEN RAISE EXCEPTION 'NOTE_LIMIT_REACHED'; END IF;

  UPDATE public.disputes
     SET notes = notes || jsonb_build_array(jsonb_build_object(
           'id', gen_random_uuid(), 'author_id', p_author_id, 'note', v_note, 'added_at', clock_timestamp()))
   WHERE id = p_dispute_id
  RETURNING * INTO v_dispute;

  RETURN to_jsonb(v_dispute);
END;
$$;

-- Resolve records the outcome in the same transaction as the ledger change (audit F03).
-- p_resolved_at is kept for signature compatibility; the database clock is used.
CREATE FUNCTION public.resolve_dispute_with_outcome_atomic(
  p_dispute_id      uuid,
  p_resolution_note text,
  p_resolved_by     uuid,
  p_resolved_at     timestamptz,
  p_outcome         text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_dispute     public.disputes;
  v_entry       public.ledger_entries;
  v_effective   numeric(15,2);
  v_resolved_at timestamptz;
  v_reversal_id uuid;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('payment_valid', 'payment_invalid') THEN
    RAISE EXCEPTION 'INVALID_OUTCOME';
  END IF;

  -- Lock the dispute, then its entry, so two admins cannot resolve (and reverse) twice.
  SELECT * INTO v_dispute FROM public.disputes WHERE id = p_dispute_id FOR UPDATE;
  IF NOT FOUND OR v_dispute.status <> 'open' THEN
    RAISE EXCEPTION 'DISPUTE_NOT_OPEN';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.workspace_members m
                  WHERE m.id = p_resolved_by AND m.workspace_id = v_dispute.workspace_id
                    AND m.role = 'admin' AND m.is_active AND m.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'RESOLVER_NOT_ADMIN';
  END IF;

  SELECT * INTO v_entry FROM public.ledger_entries WHERE id = v_dispute.ledger_entry_id FOR UPDATE;
  v_resolved_at := clock_timestamp();

  UPDATE public.disputes
     SET status          = 'resolved',
         outcome         = p_outcome,
         resolution_note = p_resolution_note,
         resolved_by     = p_resolved_by,
         resolved_at     = v_resolved_at
   WHERE id = p_dispute_id
  RETURNING * INTO v_dispute;

  UPDATE public.ledger_entries SET status = 'resolved'
   WHERE id = v_entry.id AND status = 'disputed';

  IF p_outcome = 'payment_invalid' THEN
    SELECT v_entry.base_amount + COALESCE(SUM(c.base_amount), 0)
      INTO v_effective
      FROM public.ledger_entries c
     WHERE c.corrects_entry_id = v_entry.id
       AND c.status IN ('confirmed', 'resolved');

    IF v_effective <> 0 THEN
      INSERT INTO public.ledger_entries (
        workspace_id, container_id, cycle_id, entry_type, contributor_id,
        original_amount, original_currency, base_amount,
        note, status, recorded_by, corrects_entry_id, confirmed_at, confirmed_by
      ) VALUES (
        v_entry.workspace_id, v_entry.container_id, v_entry.cycle_id,
        CASE WHEN v_entry.entry_type = 'expense' THEN 'expense' ELSE 'reversal' END,
        v_entry.contributor_id,
        -v_effective, v_entry.original_currency, -v_effective,
        'Reversed after dispute: ' || left(p_resolution_note, 400),
        'confirmed', p_resolved_by, v_entry.id, v_resolved_at, p_resolved_by
      )
      RETURNING id INTO v_reversal_id;
    END IF;
  END IF;

  RETURN to_jsonb(v_dispute) || jsonb_build_object('reversal_entry_id', v_reversal_id);
END;
$$;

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

-- =====================================================================
-- Audit fixes folded in from former migrations 005-009
-- =====================================================================

-- ── EP-01 / EP-03: a container's participants and overrides must belong to the
--    SAME workspace as the container (former migration 005) ────────────────────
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

CREATE TRIGGER trg_override_member_same_workspace
  BEFORE INSERT OR UPDATE OF container_id, member_id ON public.pool_cycle_overrides
  FOR EACH ROW EXECUTE FUNCTION public.enforce_override_member_same_workspace();

-- ── EP-11: no new money on a closed / deleted / money-off container
--    (former migration 006) ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enforce_container_open_for_money()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_status       text;
  v_deleted_at   timestamptz;
  v_enable_money boolean;
BEGIN
  IF NEW.entry_type NOT IN ('contribution', 'expense') THEN
    RETURN NEW;
  END IF;

  -- FOR SHARE: a concurrent "complete" / "delete" (which updates the container row)
  -- either finishes first and we see its result, or waits for this insert.
  SELECT status, deleted_at, enable_money
    INTO v_status, v_deleted_at, v_enable_money
  FROM public.containers
  WHERE id = NEW.container_id
  FOR SHARE;

  IF NOT FOUND
     OR v_deleted_at IS NOT NULL
     OR v_status <> 'active'
     OR NOT v_enable_money THEN
    RAISE EXCEPTION 'Container % is not open for new money entries', NEW.container_id
      USING ERRCODE = 'KT409';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ledger_container_open
  BEFORE INSERT ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.enforce_container_open_for_money();

-- ── EP-05/06/07/09: pool cycle target consistency (former migration 007).
--    set_contributor_target_atomic above already includes the EP-07 resync. ────

CREATE FUNCTION public.resync_cycle_target(p_participant uuid, p_cycle uuid, p_set_by uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cp       public.container_participants;
  v_cycle    public.container_cycles;
  v_standing public.contributor_targets;
  v_current  public.contributor_targets;
  v_ov       record;
  v_base     numeric;
  v_cur      text;
  v_carry    numeric;
  v_desired  numeric;
  v_new_id   uuid;
BEGIN
  SELECT * INTO v_cp FROM public.container_participants WHERE id = p_participant;
  IF NOT FOUND OR NOT v_cp.money_enabled THEN RETURN; END IF;

  SELECT * INTO v_cycle FROM public.container_cycles
  WHERE id = p_cycle AND container_id = v_cp.container_id;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT * INTO v_standing FROM public.contributor_targets
  WHERE container_participant_id = p_participant AND cycle_id IS NULL AND is_current = true;

  SELECT * INTO v_current FROM public.contributor_targets
  WHERE container_participant_id = p_participant AND cycle_id = p_cycle AND is_current = true
  FOR UPDATE;

  -- The latest member-level override for this cycle decides (an "adjust" after a "skip"
  -- therefore un-skips, and a later adjust replaces an earlier one).
  SELECT override_type, new_target, new_currency INTO v_ov
  FROM public.pool_cycle_overrides
  WHERE container_id = v_cp.container_id
    AND cycle_start  = v_cycle.cycle_start
    AND member_id    = v_cp.workspace_member_id
    AND override_type IN ('skip_member', 'adjust_target')
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF v_ov.override_type = 'skip_member' THEN
    IF v_current.id IS NOT NULL THEN
      UPDATE public.contributor_targets SET is_current = false, superseded_at = now() WHERE id = v_current.id;
    END IF;
    RETURN;
  END IF;

  IF v_ov.override_type = 'adjust_target' THEN
    v_base := v_ov.new_target;
    v_cur  := COALESCE(v_ov.new_currency, v_standing.target_currency, v_current.target_currency);
  ELSIF v_standing.id IS NOT NULL THEN
    v_base := v_standing.target_amount;
    v_cur  := v_standing.target_currency;
  ELSE
    RETURN;  -- nothing to derive a target from
  END IF;

  -- Debt carried INTO this cycle that has not been released stays on top of the base.
  SELECT COALESCE(SUM(amount - released_amount), 0) INTO v_carry
  FROM public.cycle_carry_forwards
  WHERE container_participant_id = p_participant AND to_cycle_id = p_cycle AND currency = v_cur;

  v_desired := v_base + v_carry;

  IF v_current.id IS NOT NULL
     AND v_current.target_amount = v_desired
     AND v_current.target_currency = v_cur THEN
    RETURN;  -- already correct
  END IF;

  IF v_current.id IS NOT NULL THEN
    UPDATE public.contributor_targets SET is_current = false, superseded_at = now() WHERE id = v_current.id;
  END IF;

  INSERT INTO public.contributor_targets (
    container_participant_id, container_id, workspace_member_id,
    cycle_id, target_amount, target_currency, due_date, is_current, set_by
  ) VALUES (
    p_participant, v_cp.container_id, v_cp.workspace_member_id,
    p_cycle, v_desired, v_cur, COALESCE(v_current.due_date, v_cycle.cycle_end), true, p_set_by
  ) RETURNING id INTO v_new_id;

  IF v_current.id IS NOT NULL THEN
    UPDATE public.contributor_targets SET superseded_by = v_new_id WHERE id = v_current.id;
  END IF;
END;
$$;

CREATE FUNCTION public.resync_upcoming_cycle_targets(p_participant uuid, p_set_by uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT cy.id
    FROM public.container_cycles cy
    JOIN public.container_participants cp ON cp.container_id = cy.container_id
    WHERE cp.id = p_participant AND cy.status = 'upcoming'
    ORDER BY cy.cycle_number
  LOOP
    PERFORM public.resync_cycle_target(p_participant, r.id, p_set_by);
  END LOOP;
END;
$$;

CREATE FUNCTION public.apply_cycle_override_atomic(
  p_container_id  uuid,
  p_cycle_id      uuid,
  p_override_type text,
  p_member_id     uuid,
  p_new_target    numeric,
  p_new_currency  text,
  p_reason        text,
  p_created_by    uuid
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cycle    public.container_cycles;
  v_cp       public.container_participants;
  v_override public.pool_cycle_overrides;
  v_owed_in  numeric;
BEGIN
  -- Serialise every override on this cycle.
  SELECT * INTO v_cycle FROM public.container_cycles
  WHERE id = p_cycle_id AND container_id = p_container_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cycle not found' USING ERRCODE = 'KT404'; END IF;
  IF v_cycle.status NOT IN ('upcoming', 'open') THEN
    RAISE EXCEPTION 'Can only override upcoming or open cycles' USING ERRCODE = 'KT422';
  END IF;

  IF p_override_type = 'pause_pool' THEN
    INSERT INTO public.pool_cycle_overrides (container_id, cycle_start, override_type, reason, created_by)
    VALUES (p_container_id, v_cycle.cycle_start, 'pause_pool', p_reason, p_created_by)
    RETURNING * INTO v_override;
    UPDATE public.container_cycles SET status = 'skipped' WHERE id = p_cycle_id;
    RETURN jsonb_build_object('override', to_jsonb(v_override));
  END IF;

  IF p_override_type NOT IN ('skip_member', 'adjust_target') THEN
    RAISE EXCEPTION 'Unknown override type' USING ERRCODE = 'KT422';
  END IF;

  SELECT * INTO v_cp FROM public.container_participants
  WHERE container_id = p_container_id AND workspace_member_id = p_member_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Participant not found in this container' USING ERRCODE = 'KT404'; END IF;

  IF p_override_type = 'adjust_target' AND (p_new_target IS NULL OR p_new_target <= 0) THEN
    RAISE EXCEPTION 'new_target must be greater than zero' USING ERRCODE = 'KT422';
  END IF;

  IF p_override_type = 'skip_member' THEN
    -- Excusing someone must not hide money that is already in flight or owed.
    IF EXISTS (
      SELECT 1 FROM public.ledger_entries
      WHERE cycle_id = p_cycle_id AND contributor_id = p_member_id
        AND entry_type <> 'expense' AND status <> 'reversed'
    ) THEN
      RAISE EXCEPTION 'This member already has payments recorded for this cycle. Adjust the target instead of skipping.'
        USING ERRCODE = 'KT409';
    END IF;

    SELECT COALESCE(SUM(amount - released_amount), 0) INTO v_owed_in
    FROM public.cycle_carry_forwards
    WHERE container_participant_id = v_cp.id AND to_cycle_id = p_cycle_id;
    IF v_owed_in > 0 THEN
      RAISE EXCEPTION 'This cycle includes % carried forward from an earlier cycle. Adjust the target instead of skipping.', v_owed_in
        USING ERRCODE = 'KT409';
    END IF;
  END IF;

  -- clock_timestamp(), not the column default now(): "latest override wins" must stay
  -- deterministic even when two overrides are written inside one transaction.
  INSERT INTO public.pool_cycle_overrides (
    container_id, cycle_start, override_type, member_id, new_target, new_currency, reason, created_by, created_at
  ) VALUES (
    p_container_id, v_cycle.cycle_start, p_override_type, p_member_id,
    CASE WHEN p_override_type = 'adjust_target' THEN p_new_target END,
    CASE WHEN p_override_type = 'adjust_target' THEN p_new_currency END,
    p_reason, p_created_by, clock_timestamp()
  ) RETURNING * INTO v_override;

  -- The point of the whole function: change the amount members are actually billed.
  PERFORM public.resync_cycle_target(v_cp.id, p_cycle_id, p_created_by);

  RETURN jsonb_build_object('override', to_jsonb(v_override));
END;
$$;

CREATE FUNCTION public.reconcile_carry_forward(p_cycle uuid, p_contributor uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cf          public.cycle_carry_forwards;
  v_target      numeric;
  v_paid        numeric;
  v_outstanding numeric;
  v_delta       numeric;
  v_to          public.contributor_targets;
  v_new_id      uuid;
BEGIN
  -- The row lock makes concurrent confirmations take turns, so one payment can never
  -- release the same debt twice.
  SELECT * INTO v_cf FROM public.cycle_carry_forwards
  WHERE from_cycle_id = p_cycle AND workspace_member_id = p_contributor
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT target_amount INTO v_target FROM public.contributor_targets
  WHERE container_participant_id = v_cf.container_participant_id AND cycle_id = p_cycle AND is_current = true;
  IF NOT FOUND THEN RETURN; END IF;

  -- Same definition of "paid" as the lifecycle job: PAID statuses, credits only.
  SELECT COALESCE(SUM(base_amount), 0) INTO v_paid
  FROM public.ledger_entries
  WHERE cycle_id = p_cycle AND contributor_id = p_contributor
    AND status IN ('confirmed', 'resolved') AND entry_type <> 'expense';

  v_outstanding := GREATEST(v_target - v_paid, 0);
  -- Debt the member no longer owes = what was carried minus what is still outstanding.
  v_delta := GREATEST(v_cf.amount - v_outstanding, 0) - v_cf.released_amount;
  IF v_delta <= 0 THEN RETURN; END IF;

  SELECT * INTO v_to FROM public.contributor_targets
  WHERE container_participant_id = v_cf.container_participant_id AND cycle_id = v_cf.to_cycle_id AND is_current = true
  FOR UPDATE;

  UPDATE public.cycle_carry_forwards SET released_amount = released_amount + v_delta WHERE id = v_cf.id;

  IF v_to.id IS NOT NULL THEN
    UPDATE public.contributor_targets SET is_current = false, superseded_at = now() WHERE id = v_to.id;

    INSERT INTO public.contributor_targets (
      container_participant_id, container_id, workspace_member_id,
      cycle_id, target_amount, target_currency, due_date, is_current, set_by
    ) VALUES (
      v_to.container_participant_id, v_to.container_id, v_to.workspace_member_id,
      v_to.cycle_id, GREATEST(v_to.target_amount - v_delta, 0), v_to.target_currency, v_to.due_date, true, v_to.set_by
    ) RETURNING id INTO v_new_id;

    UPDATE public.contributor_targets SET superseded_by = v_new_id WHERE id = v_to.id;

    -- If that cycle has itself closed and carried ITS shortfall on, that shortfall just
    -- shrank too: follow the chain.
    PERFORM public.reconcile_carry_forward(v_cf.to_cycle_id, p_contributor);
  END IF;
END;
$$;

CREATE FUNCTION public.trg_reconcile_carry_forward()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.cycle_id IS NOT NULL
     AND NEW.contributor_id IS NOT NULL
     AND NEW.entry_type <> 'expense'
     AND NEW.status IN ('confirmed', 'resolved') THEN
    PERFORM public.reconcile_carry_forward(NEW.cycle_id, NEW.contributor_id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ledger_reconcile_carry_forward
  AFTER INSERT OR UPDATE OF status, base_amount, cycle_id ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.trg_reconcile_carry_forward();

-- ── EP-15: one live conversion per source event (former migration 008).
--    convert_event_to_recurring_atomic above already refuses a repeat conversion. ─
CREATE UNIQUE INDEX IF NOT EXISTS uq_containers_one_live_conversion
  ON public.containers (converted_from_id)
  WHERE converted_from_id IS NOT NULL AND deleted_at IS NULL;

-- (EP-19, former migration 009: containers.public_show_names now defaults to false,
--  see the containers table definition above.)

-- =====================================================================
-- Members integrity (same objects as 006_members_integrity.sql)
-- =====================================================================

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

-- ── Atomic milestone photo append (same as migration 003) ─────────────────────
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

-- ── SEC-001: lock down the public schema (former migration 002) ───────────────
-- All data access goes through the Express API with the service_role key, which
-- bypasses RLS. Enabling RLS (no policies) and removing anon/authenticated access
-- stops the public anon key from reading/writing tables or calling RPCs through
-- PostgREST. This block must stay LAST so it covers every object created above.
-- Row level security works on any Postgres; the role-based grants only run where the
-- Supabase roles exist (plain Postgres in CI has no anon/authenticated/service_role).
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

  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) = 3 THEN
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
  END IF;
END $$;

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

CREATE TRIGGER trg_members_release_access
    AFTER UPDATE OF role, is_active, deleted_at ON public.workspace_members
    FOR EACH ROW EXECUTE FUNCTION public.release_member_access();

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) = 3 THEN
    REVOKE ALL ON FUNCTION public.release_member_access() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.release_member_access() TO service_role;
  END IF;
END $$;
