const { context } = require('./agent-proposal');
const participantAddition = require('./agent-participant-addition');
const { containerCompletionMilestoneId } = require('../../src/validators/container-completion.validator');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PROPOSAL_ID = '55555555-5555-4555-8555-555555555555';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const EXECUTION_TIME = '2026-12-07T10:00:00.000Z';
const DB_CLOCK_TIME = '2026-12-07T10:00:00.250Z';
const ACTOR_ID = context().member.id;
const WORKSPACE_ID = context().workspace.id;
const adminContext = participantAddition.adminContext;
const adminMember = participantAddition.adminMember;
// Independent of the production builder only in intent: the id is a fixed function of the proposal id.
const MILESTONE_ID = containerCompletionMilestoneId(PROPOSAL_ID);

// Independent fixtures: expected values are kept separate from the production builders.
const completionContext = (container = {}, effects = {}, changes = {}) => ({
  workspace_id: WORKSPACE_ID, actor_member_id: ACTOR_ID, member_role: 'admin',
  container: { container_id: CONTAINER_ID, name: 'Family savings pool', container_type: 'event', status: 'active',
    enable_money: true, enable_tasks: true, updated_at: REVIEWED_TIME, ...container },
  effects: { participant_count: 3, open_task_count: 2, unsettled_entry_count: 1, ...effects },
  ...changes,
});
const parameters = (overrides = {}) => ({ container_id: CONTAINER_ID, outcome_details: null, ...overrides });
const after = (container = {}, effects = {}) => {
  const ctx = completionContext();
  return {
    container: { container_id: CONTAINER_ID, name: 'Family savings pool', container_type: 'event', status: 'completed',
      completed_at: 'on_approval', outcome_details: null, outcome_files: 'unchanged', updated_at: 'on_approval', ...container },
    effects: {
      milestone: { milestone_id: MILESTONE_ID, title: 'Family savings pool completed', milestone_type: 'custom', milestone_date: 'on_approval',
        description_from_outcome_details: false, created_by: ACTOR_ID, mode: 'best_effort_after_completion', ...(effects.milestone || {}) },
      notification: { type: 'container_completed', recipient_count: ctx.effects.participant_count, mode: 'best_effort_after_completion',
        ...(effects.notification || {}) },
      left_unchanged: { open_task_count: ctx.effects.open_task_count, unsettled_entry_count: ctx.effects.unsettled_entry_count,
        tasks: 'unchanged', ledger_entries: 'unchanged', participants: 'unchanged', ...(effects.left_unchanged || {}) },
    },
  };
};
const result = (overrides = {}, milestone = {}) => ({
  container_id: CONTAINER_ID, status: 'completed', completed_at: EXECUTION_TIME, updated_at: EXECUTION_TIME, outcome_details: null,
  milestone: { milestone_id: MILESTONE_ID, outcome: 'created', ...milestone }, ...overrides,
});

// Stored rows as the database returns them.
const workspaceRow = (overrides = {}) => ({ id: WORKSPACE_ID, deleted_at: null, ...overrides });
const actorRow = (overrides = {}) => ({
  id: ACTOR_ID, workspace_id: WORKSPACE_ID, user_id: context().userId, role: 'admin', is_active: true, is_proxy: false, display_name: 'Adaeze',
  updated_at: REVIEWED_TIME, deleted_at: null, ...overrides,
});
const containerRow = (overrides = {}) => ({
  id: CONTAINER_ID, workspace_id: WORKSPACE_ID, name: 'Family savings pool', container_type: 'event', status: 'active',
  enable_money: true, enable_tasks: true, updated_at: REVIEWED_TIME, completed_at: null, outcome_details: null, outcome_files: [],
  deleted_at: null, ...overrides,
});
// What the conditional update returns.
const updatedRow = (overrides = {}) => ({
  id: CONTAINER_ID, status: 'completed', completed_at: EXECUTION_TIME, outcome_details: null, updated_at: DB_CLOCK_TIME, ...overrides,
});

module.exports = {
  CONTAINER_ID, PROPOSAL_ID, MILESTONE_ID, REVIEWED_TIME, EXECUTION_TIME, DB_CLOCK_TIME, ACTOR_ID, WORKSPACE_ID, adminContext, adminMember,
  completionContext, parameters, after, result, workspaceRow, actorRow, containerRow, updatedRow,
};
