const { context } = require('./agent-proposal');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CYCLE_ID = '12121212-1212-4212-8212-121212121212';
const PARTICIPANT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MEMBER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TARGET_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const NEW_TARGET_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const OVERRIDE_ID = '13131313-1313-4313-8313-131313131313';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const SET_AT = '2026-11-01T09:00:00.000Z';
const REASON = 'Chika is travelling for the whole of November';

// Independent fixtures: expected values are kept separate from the production builders.
const cycleTarget = (overrides = {}) => ({
  target_id: TARGET_ID, target_amount: 5000, target_currency: 'NGN', due_date: '2026-11-30', set_at: SET_AT, ...overrides,
});
const cycleParticipant = (overrides = {}) => ({
  participant_id: PARTICIPANT_ID, workspace_member_id: MEMBER_ID, display_name: 'Chika Okafor', selected_member_role: 'member',
  selected_member_proxy: false, money_enabled: true, paid_entry_count: 0, current_target: cycleTarget(), ...overrides,
});
// participant: undefined -> the default selected participant, null -> a pool-wide selection, object -> overrides.
const overrideContext = (changes = {}, cycle = {}, participant) => ({
  workspace_id: context().workspace.id, actor_member_id: context().member.id, member_role: 'admin', workspace_base_currency: 'NGN',
  container_id: CONTAINER_ID, container_name: 'Family savings pool', container_type: 'recurring', container_status: 'active',
  container_updated_at: REVIEWED_TIME,
  cycle: { cycle_id: CYCLE_ID, cycle_number: 11, cycle_start: '2026-11-01', cycle_end: '2026-11-30', status: 'open', paid_entry_count: 0, ...cycle },
  participant: participant === null ? null : cycleParticipant(participant), ...changes,
});
const pauseParameters = (overrides = {}) => ({
  container_id: CONTAINER_ID, cycle_id: CYCLE_ID, override_type: 'pause_pool', participant_id: null, new_target: null, new_currency: null,
  reason: REASON, ...overrides,
});
const skipParameters = (overrides = {}) => ({
  container_id: CONTAINER_ID, cycle_id: CYCLE_ID, override_type: 'skip_member', participant_id: PARTICIPANT_ID, new_target: null,
  new_currency: null, reason: REASON, ...overrides,
});
const adjustParameters = (overrides = {}) => ({
  container_id: CONTAINER_ID, cycle_id: CYCLE_ID, override_type: 'adjust_target', participant_id: PARTICIPANT_ID, new_target: 7500.5,
  new_currency: 'NGN', reason: REASON, ...overrides,
});
const baseAfter = {
  container_id: CONTAINER_ID, cycle_id: CYCLE_ID, cycle_number: 11, cycle_start: '2026-11-01', cycle_end: '2026-11-30', cycle_status_before: 'open',
  reason: REASON,
};
const previousTarget = { target_id: TARGET_ID, target_amount: 5000, target_currency: 'NGN', due_date: '2026-11-30' };
const pauseAfter = (overrides = {}) => ({ ...baseAfter, override_type: 'pause_pool', cycle_status_after: 'skipped', participant_id: null,
  workspace_member_id: null, previous_target: null, new_target: null, effect: 'cycle_skipped_member_targets_kept', ...overrides });
const skipAfter = (overrides = {}) => ({ ...baseAfter, override_type: 'skip_member', cycle_status_after: 'open', participant_id: PARTICIPANT_ID,
  workspace_member_id: MEMBER_ID, previous_target: previousTarget, new_target: null, effect: 'member_target_removed', ...overrides });
const adjustAfter = (overrides = {}) => ({ ...baseAfter, override_type: 'adjust_target', cycle_status_after: 'open', participant_id: PARTICIPANT_ID,
  workspace_member_id: MEMBER_ID, previous_target: previousTarget,
  new_target: { target_amount: 7500.5, target_currency: 'NGN', due_date: '2026-11-30' }, effect: 'member_target_replaced', ...overrides });

// What apply_cycle_override_atomic returns (to_jsonb of the affected rows).
const rpcOverrideRow = (overrides = {}) => ({
  id: OVERRIDE_ID, container_id: CONTAINER_ID, cycle_start: '2026-11-01', override_type: 'adjust_target', member_id: MEMBER_ID,
  new_target: 7500.5, new_currency: 'NGN', reason: REASON, created_by: context().member.id, created_at: '2026-11-15T12:02:00.000Z', ...overrides,
});
const rpcCycleRow = (overrides = {}) => ({
  id: CYCLE_ID, container_id: CONTAINER_ID, cycle_number: 11, cycle_start: '2026-11-01', cycle_end: '2026-11-30', status: 'open', ...overrides,
});
const rpcPrevious = (overrides = {}) => ({
  id: TARGET_ID, container_participant_id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, cycle_id: CYCLE_ID,
  target_amount: 5000, target_currency: 'NGN', due_date: '2026-11-30', is_current: false, superseded_by: NEW_TARGET_ID,
  superseded_at: '2026-11-15T12:02:00.000Z', set_by: context().member.id, set_at: SET_AT, ...overrides,
});
const rpcNewTarget = (overrides = {}) => ({
  id: NEW_TARGET_ID, container_participant_id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, cycle_id: CYCLE_ID,
  target_amount: 7500.5, target_currency: 'NGN', due_date: '2026-11-30', is_current: true, superseded_by: null, superseded_at: null,
  set_by: context().member.id, set_at: '2026-11-15T12:02:00.000Z', ...overrides,
});
const rpcAdjust = (overrides = {}) => ({ applied: true, override: rpcOverrideRow(), cycle: rpcCycleRow(), previous_target: rpcPrevious(),
  new_target: rpcNewTarget(), ...overrides });
const rpcSkip = (overrides = {}) => ({ applied: true, override: rpcOverrideRow({ override_type: 'skip_member', new_target: null, new_currency: null }),
  cycle: rpcCycleRow(), previous_target: rpcPrevious({ superseded_by: null }), new_target: null, ...overrides });
const rpcPause = (overrides = {}) => ({ applied: true,
  override: rpcOverrideRow({ override_type: 'pause_pool', member_id: null, new_target: null, new_currency: null }),
  cycle: rpcCycleRow({ status: 'skipped' }), previous_target: null, new_target: null, ...overrides });

module.exports = { CONTAINER_ID, CYCLE_ID, PARTICIPANT_ID, MEMBER_ID, TARGET_ID, NEW_TARGET_ID, OVERRIDE_ID, REVIEWED_TIME, SET_AT, REASON,
  cycleTarget, cycleParticipant, overrideContext, pauseParameters, skipParameters, adjustParameters, pauseAfter, skipAfter, adjustAfter,
  rpcOverrideRow, rpcCycleRow, rpcPrevious, rpcNewTarget, rpcAdjust, rpcSkip, rpcPause };
