# Reviewed cycle override — proposed transactional patch (NOT applied)

**Status: approved and implemented** in the consolidated schema
(`migrations/001_schema.sql`) and the reviewed override service. The repository
owner approved the single RPC for all three override types and the rules below.
It has **not been deployed to any existing database**; existing deployments need
the function and ACL block applied separately, followed by a PostgREST schema
cache reload. Local-stack validation is pending (no Docker in the authoring
environment).

## Why a patch is needed

`override_cycle` must (a) pause a cycle and (b) really change a member's target
for an existing cycle. Findings from the current code:

- `generateCycles` reads `pool_cycle_overrides` only when it **creates** a cycle
  (`upsert … ignoreDuplicates`; an existing cycle returns no row, so its targets
  are never rebuilt). `overrideCycle` only accepts cycles that already exist
  (`upcoming` / `open`). So today a stored `skip_member` / `adjust_target` row
  changes **nothing**; only `pause_pool` has an effect (cycle -> `skipped`).
- Changing an existing cycle's target means superseding a `contributor_targets`
  row (`cycle_id = <cycle>`, `is_current = true`) and, for an adjustment,
  inserting its replacement. That is two writes plus the override row, with no
  version column. The existing precedent (`apply_cycle_carry_forward_atomic`)
  does exactly this inside an RPC, so a single RPC is the safe route; doing it
  from the service would leave a window where a member has **no** current target.
- Because an RPC is needed anyway, one RPC for all three types also makes the
  pause (status flip + override row) atomic, replacing the "status flip first,
  then row, partial = indeterminate" fallback.

## New function

```sql
CREATE OR REPLACE FUNCTION public.apply_cycle_override_atomic(
    p_workspace_id          uuid,
    p_container_id          uuid,
    p_cycle_id              uuid,
    p_override_type         text,
    p_member_id             uuid,     -- NULL for pause_pool
    p_new_target            numeric,  -- adjust_target only
    p_new_currency          text,     -- adjust_target only
    p_reason                text,
    p_set_by                uuid,
    p_expected_cycle_status text,     -- reviewed cycle status ('upcoming' | 'open')
    p_expected_target_id    uuid      -- reviewed current cycle target id (skip/adjust)
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $$
DECLARE
    v_actor       public.workspace_members;
    v_container   public.containers;
    v_cycle       public.container_cycles;
    v_participant public.container_participants;
    v_previous    public.contributor_targets;
    v_new         public.contributor_targets;
    v_override    public.pool_cycle_overrides;
    v_paid        integer;
BEGIN
    IF p_override_type NOT IN ('pause_pool', 'skip_member', 'adjust_target') THEN
        RAISE EXCEPTION 'INVALID_OVERRIDE_TYPE';
    END IF;
    IF p_override_type = 'pause_pool'
       AND (p_member_id IS NOT NULL OR p_new_target IS NOT NULL OR p_new_currency IS NOT NULL
            OR p_expected_target_id IS NOT NULL) THEN
        RAISE EXCEPTION 'INVALID_OVERRIDE_ARGUMENTS';
    END IF;
    IF p_override_type = 'skip_member'
       AND (p_member_id IS NULL OR p_new_target IS NOT NULL OR p_new_currency IS NOT NULL
            OR p_expected_target_id IS NULL) THEN
        RAISE EXCEPTION 'INVALID_OVERRIDE_ARGUMENTS';
    END IF;
    IF p_override_type = 'adjust_target'
       AND (p_member_id IS NULL OR p_new_target IS NULL OR p_new_target <= 0
            OR p_new_currency IS NULL OR p_expected_target_id IS NULL) THEN
        RAISE EXCEPTION 'INVALID_OVERRIDE_ARGUMENTS';
    END IF;

    -- Lock order: actor -> container -> cycle -> participant -> target row.
    SELECT * INTO v_actor FROM public.workspace_members
     WHERE id = p_set_by AND workspace_id = p_workspace_id AND role = 'admin'
       AND is_active = true AND is_proxy = false AND deleted_at IS NULL
       FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('applied', false, 'reason', 'actor_not_admin'); END IF;

    SELECT * INTO v_container FROM public.containers
     WHERE id = p_container_id AND workspace_id = p_workspace_id AND deleted_at IS NULL
       AND container_type = 'recurring' AND status = 'active'
       FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('applied', false, 'reason', 'container_not_eligible'); END IF;

    SELECT * INTO v_cycle FROM public.container_cycles
     WHERE id = p_cycle_id AND container_id = p_container_id
       FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('applied', false, 'reason', 'cycle_not_found'); END IF;
    IF v_cycle.status IS DISTINCT FROM p_expected_cycle_status
       OR v_cycle.status NOT IN ('upcoming', 'open') THEN
        RETURN jsonb_build_object('applied', false, 'reason', 'cycle_changed');
    END IF;

    IF p_override_type = 'pause_pool' THEN
        SELECT count(*) INTO v_paid FROM public.ledger_entries
         WHERE cycle_id = p_cycle_id AND status IN ('confirmed', 'resolved');
        IF v_paid > 0 THEN RETURN jsonb_build_object('applied', false, 'reason', 'cycle_has_paid_entries'); END IF;

        UPDATE public.container_cycles SET status = 'skipped'
         WHERE id = p_cycle_id RETURNING * INTO v_cycle;
    ELSE
        SELECT * INTO v_participant FROM public.container_participants
         WHERE container_id = p_container_id AND workspace_member_id = p_member_id
           AND money_enabled = true
           FOR SHARE;
        IF NOT FOUND THEN RETURN jsonb_build_object('applied', false, 'reason', 'participant_not_eligible'); END IF;

        SELECT * INTO v_previous FROM public.contributor_targets
         WHERE container_participant_id = v_participant.id AND cycle_id = p_cycle_id AND is_current = true
           FOR UPDATE;
        IF NOT FOUND THEN RETURN jsonb_build_object('applied', false, 'reason', 'no_cycle_target'); END IF;
        IF v_previous.id IS DISTINCT FROM p_expected_target_id THEN
            RETURN jsonb_build_object('applied', false, 'reason', 'target_changed');
        END IF;

        IF p_override_type = 'skip_member' THEN
            SELECT count(*) INTO v_paid FROM public.ledger_entries
             WHERE cycle_id = p_cycle_id AND contributor_id = p_member_id AND status IN ('confirmed', 'resolved');
            IF v_paid > 0 THEN RETURN jsonb_build_object('applied', false, 'reason', 'member_has_paid_entries'); END IF;
        END IF;

        UPDATE public.contributor_targets
           SET is_current = false, superseded_at = now()
         WHERE id = v_previous.id
         RETURNING * INTO v_previous;

        IF p_override_type = 'adjust_target' THEN
            INSERT INTO public.contributor_targets (
                container_participant_id, container_id, workspace_member_id, cycle_id,
                target_amount, target_currency, due_date, is_current, set_by)
            VALUES (
                v_previous.container_participant_id, p_container_id, p_member_id, p_cycle_id,
                p_new_target, p_new_currency, v_previous.due_date, true, p_set_by)
            RETURNING * INTO v_new;

            UPDATE public.contributor_targets SET superseded_by = v_new.id
             WHERE id = v_previous.id RETURNING * INTO v_previous;
        END IF;
    END IF;

    INSERT INTO public.pool_cycle_overrides (
        container_id, cycle_start, override_type, member_id, new_target, new_currency, reason, created_by)
    VALUES (
        p_container_id, v_cycle.cycle_start, p_override_type,
        CASE WHEN p_override_type = 'pause_pool' THEN NULL ELSE p_member_id END,
        CASE WHEN p_override_type = 'adjust_target' THEN p_new_target ELSE NULL END,
        CASE WHEN p_override_type = 'adjust_target' THEN p_new_currency ELSE NULL END,
        p_reason, p_set_by)
    RETURNING * INTO v_override;

    RETURN jsonb_build_object(
        'applied', true,
        'override', to_jsonb(v_override),
        'cycle', to_jsonb(v_cycle),
        'previous_target', CASE WHEN v_previous.id IS NULL THEN NULL ELSE to_jsonb(v_previous) END,
        'new_target', CASE WHEN v_new.id IS NULL THEN NULL ELSE to_jsonb(v_new) END);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_cycle_override_atomic(uuid, uuid, uuid, text, uuid, numeric, text, text, uuid, text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_cycle_override_atomic(uuid, uuid, uuid, text, uuid, numeric, text, text, uuid, text, uuid)
    TO service_role;
```

The ordinary HTTP `overrideCycle` path is not touched (its `skip_member` /
`adjust_target` rows remain record-only for existing cycles).

## Semantics the agent would present

| Type | Effect on the existing cycle | Not changed |
|---|---|---|
| `pause_pool` | Cycle `upcoming`/`open` -> `skipped` (reminders, auto-open, dashboard "current cycle" and carry-forward ignore it). Override row stored. | Its generated per-member target rows and ledger entries. Rejected if the cycle has paid (`confirmed`/`resolved`) entries. Not reversible through the API. |
| `skip_member` | The member's current target row for that cycle is superseded and **not** replaced, so the cycle shows no target for them. Override row stored. | Other members, the base target, ledger entries. Rejected if the member has paid entries in that cycle. |
| `adjust_target` | The member's current cycle target is superseded and replaced by a new row in the workspace base currency with the **same due date**. Override row stored. | Base target (use `set_target`), ledger entries, other cycles. Allowed even with paid entries. |

## Decisions (approved)

1. One RPC for all three types, which also makes the pause atomic.
2. `skip_member` rejected when the member already paid in that cycle; `adjust_target` allowed regardless.
3. skip/adjust require an existing current target for that member and cycle.
4. Adjust keeps the previous due date and uses the workspace base currency.
