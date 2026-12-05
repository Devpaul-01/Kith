const { context } = require('./agent-proposal');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PARTICIPANT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MEMBER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TARGET_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const NEW_TARGET_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const SET_AT = '2026-11-01T09:00:00.000Z';

// Independent fixtures: expected values are kept separate from the production builders.
const storedTarget = (overrides = {}) => ({
  target_id: TARGET_ID, target_amount: 5000, target_currency: 'NGN', due_date: '2026-12-31', set_at: SET_AT, ...overrides,
});
const targetContext = (overrides = {}, participant = {}, currentTarget = storedTarget()) => ({
  workspace_id: context().workspace.id, actor_member_id: context().member.id, member_role: 'admin', workspace_base_currency: 'NGN',
  container_id: CONTAINER_ID, container_name: 'Family meeting', container_type: 'event', container_status: 'active',
  enable_money: true, container_updated_at: REVIEWED_TIME,
  participant: { participant_id: PARTICIPANT_ID, workspace_member_id: MEMBER_ID, display_name: 'Chika Okafor',
    selected_member_role: 'member', selected_member_proxy: false, money_enabled: true, ...participant },
  current_target: currentTarget, generated_cycle_target_count: 0, ...overrides,
});
const targetParameters = (overrides = {}) => ({
  container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, target_amount: 7500.5, target_currency: 'NGN', due_date: '2027-01-31', ...overrides,
});
const targetAfterState = (overrides = {}) => ({
  participant_id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, target_amount: 7500.5, target_currency: 'NGN',
  due_date: '2027-01-31', previous_target: { target_id: TARGET_ID, target_amount: 5000, target_currency: 'NGN', due_date: '2026-12-31' },
  scope: 'event_target', existing_cycle_targets_unchanged: 0, ...overrides,
});
// What set_contributor_target_atomic returns (to_jsonb of the two contributor_targets rows).
const rpcNewTarget = (overrides = {}) => ({
  id: NEW_TARGET_ID, container_participant_id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, cycle_id: null,
  target_amount: 7500.5, target_currency: 'NGN', due_date: '2027-01-31', is_current: true, superseded_by: null, superseded_at: null,
  set_by: context().member.id, set_at: '2026-11-15T12:02:00.000Z', ...overrides,
});
const rpcPrevious = (overrides = {}) => ({
  id: TARGET_ID, container_participant_id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, cycle_id: null,
  target_amount: 5000, target_currency: 'NGN', due_date: '2026-12-31', is_current: false, superseded_by: NEW_TARGET_ID,
  superseded_at: '2026-11-15T12:02:00.000Z', set_by: context().member.id, set_at: SET_AT, ...overrides,
});
const rpcResult = (overrides = {}) => ({ new_target: rpcNewTarget(), previous_target: rpcPrevious(), ...overrides });

module.exports = { CONTAINER_ID, PARTICIPANT_ID, MEMBER_ID, TARGET_ID, NEW_TARGET_ID, REVIEWED_TIME, SET_AT, storedTarget, targetContext,
  targetParameters, targetAfterState, rpcNewTarget, rpcPrevious, rpcResult };
