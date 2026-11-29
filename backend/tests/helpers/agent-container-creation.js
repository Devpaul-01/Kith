const { context, member } = require('./agent-proposal');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const adminContext = () => ({ ...context(), member: { ...context().member, role: 'admin' } });
const adminMember = (overrides = {}) => ({ ...member(), role: 'admin', is_proxy: false, deleted_at: null, ...overrides });
const creationWorkspace = (overrides = {}) => ({
  id: context().workspace.id, name: 'Family', base_currency: 'GBP', updated_at: '2026-11-14T12:00:00.000Z',
  deleted_at: null, ...overrides,
});
const creationContext = (overrides = {}) => ({
  workspace_id: context().workspace.id, workspace_name: 'Family',
  workspace_updated_at: '2026-11-14T12:00:00.000Z',
  actor_member_id: context().member.id, member_role: 'admin', workspace_base_currency: 'GBP', ...overrides,
});
const creationArguments = (overrides = {}) => ({
  name: 'Family groceries', subtitle: 'November plans', description: 'Shared event',
  enable_money: true, enable_tasks: true, event_date: '2026-12-01',
  event_type: 'Family meeting', event_type_category: 'logistical', ...overrides,
});
const creationData = (overrides = {}) => ({ ...creationArguments(), container_type: 'event', ...overrides });
const creationState = (overrides = {}) => ({
  ...creationData(), container_id: CONTAINER_ID, workspace_id: context().workspace.id,
  created_by: context().member.id, status: 'active', recurrence_cadence: null,
  recurrence_days: null, recurrence_start: null, recurrence_end: null,
  carry_forward_unpaid: false, auto_generate_cycles: true,
  budget_target: null, budget_currency: null, public_token: null, public_show_names: true,
  cover_photos: [], outcome_details: null, outcome_files: [],
  converted_from_id: null, completed_at: null, deleted_at: null, ...overrides,
});
const creationAfter = (overrides = {}) => ({
  ...creationState(), created_at: 'on_approval', updated_at: 'on_approval', ...overrides,
});
const creationResult = (overrides = {}) => ({
  ...creationState(), created_at: '2026-11-14T12:02:00.000Z', updated_at: '2026-11-14T12:02:00.000Z',
  ...overrides,
});
const createdContainer = (overrides = {}) => {
  const { container_id, ...state } = creationResult();
  return { ...state, id: container_id, ...overrides };
};

// Recurring pools. The start is far in the future so the real-clock start-date
// floor never makes these fixtures time-dependent.
const recurringArguments = (overrides = {}) => ({
  name: 'Monthly rent', description: 'Shared rent pool', container_type: 'recurring',
  recurrence_cadence: 'monthly', recurrence_start: '2099-01-01', enable_money: true, budget_target: 1500.5,
  ...overrides,
});
const recurringData = (overrides = {}) => ({
  name: 'Monthly rent', subtitle: null, description: 'Shared rent pool', container_type: 'recurring',
  enable_money: true, enable_tasks: false, recurrence_cadence: 'monthly', recurrence_days: null,
  recurrence_start: '2099-01-01', recurrence_end: null, budget_target: 1500.5, ...overrides,
});
const recurringState = (overrides = {}) => ({
  container_id: CONTAINER_ID, workspace_id: context().workspace.id, name: 'Monthly rent', subtitle: null,
  description: 'Shared rent pool', container_type: 'recurring', enable_money: true, enable_tasks: false,
  event_date: null, event_type: null, event_type_category: 'other', recurrence_cadence: 'monthly',
  recurrence_days: null, recurrence_start: '2099-01-01', recurrence_end: null, carry_forward_unpaid: false,
  auto_generate_cycles: true, budget_target: 1500.5, budget_currency: 'GBP', public_token: null,
  public_show_names: true, cover_photos: [], status: 'active', outcome_details: null, outcome_files: [],
  converted_from_id: null, completed_at: null, deleted_at: null, created_by: context().member.id, ...overrides,
});
const recurringAfter = (overrides = {}) => ({
  ...recurringState(), created_at: 'on_approval', updated_at: 'on_approval', ...overrides,
});
const recurringResult = (overrides = {}) => ({
  ...recurringState(), created_at: '2026-11-14T12:02:00.000Z', updated_at: '2026-11-14T12:02:00.000Z', ...overrides,
});
const createdPool = (overrides = {}) => {
  const { container_id, ...state } = recurringResult();
  return { ...state, id: container_id, ...overrides };
};

module.exports = {
  CONTAINER_ID, adminContext, adminMember, creationWorkspace, creationContext,
  creationArguments, creationData, creationState, creationAfter, creationResult, createdContainer,
  recurringArguments, recurringData, recurringState, recurringAfter, recurringResult, createdPool,
};
