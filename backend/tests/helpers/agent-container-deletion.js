const { context } = require('./agent-proposal');
const participantAddition = require('./agent-participant-addition');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PROPOSAL_ID = '55555555-5555-4555-8555-555555555555';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const EXECUTION_TIME = '2026-12-07T10:00:00.000Z';
const DB_CLOCK_TIME = '2026-12-07T10:00:00.250Z';
const ACTOR_ID = context().member.id;
const WORKSPACE_ID = context().workspace.id;
const adminContext = participantAddition.adminContext;
const adminMember = participantAddition.adminMember;

// Independent fixtures: expected values are kept separate from the production builders.
const deletionContext = (container = {}, effects = {}, changes = {}) => ({
  workspace_id: WORKSPACE_ID, actor_member_id: ACTOR_ID, member_role: 'admin',
  container: { container_id: CONTAINER_ID, name: 'Family savings pool', container_type: 'event', status: 'active',
    enable_money: true, enable_tasks: true, updated_at: REVIEWED_TIME, ...container },
  effects: { participant_count: 3, task_count: 4, ledger_entry_count: 6, unsettled_entry_count: 2, paid_entry_count: 0, ...effects },
  ...changes,
});
const parameters = (overrides = {}) => ({ container_id: CONTAINER_ID, ...overrides });
const after = (container = {}, preserved = {}) => ({
  container: { container_id: CONTAINER_ID, name: 'Family savings pool', container_type: 'event', status: 'active',
    deleted_at: 'on_approval', updated_at: 'on_approval', ...container },
  effects: {
    deletion: 'soft_delete', visibility: 'hidden_from_normal_views', restore: 'existing_admin_restore', paid_entry_count: 0,
    preserved: { participant_count: 3, task_count: 4, ledger_entry_count: 6, unsettled_entry_count: 2, participants: 'preserved',
      tasks: 'preserved', ledger_entries: 'preserved', proofs: 'preserved', audit_history: 'preserved', ...preserved },
    notification: 'none',
  },
});
const result = (overrides = {}) => ({
  container_id: CONTAINER_ID, status: 'active', deleted_at: EXECUTION_TIME, updated_at: DB_CLOCK_TIME, ...overrides,
});

// Stored rows as the database returns them.
const actorRow = (overrides = {}) => ({
  id: ACTOR_ID, workspace_id: WORKSPACE_ID, user_id: context().userId, role: 'admin', is_active: true, is_proxy: false, display_name: 'Adaeze',
  updated_at: REVIEWED_TIME, deleted_at: null, ...overrides,
});
const containerRow = (overrides = {}) => ({
  id: CONTAINER_ID, workspace_id: WORKSPACE_ID, name: 'Family savings pool', container_type: 'event', status: 'active',
  enable_money: true, enable_tasks: true, updated_at: REVIEWED_TIME, deleted_at: null, ...overrides,
});
// What the conditional update returns.
const updatedRow = (overrides = {}) => ({ id: CONTAINER_ID, status: 'active', deleted_at: EXECUTION_TIME, updated_at: DB_CLOCK_TIME, ...overrides });

module.exports = {
  CONTAINER_ID, PROPOSAL_ID, REVIEWED_TIME, EXECUTION_TIME, DB_CLOCK_TIME, ACTOR_ID, WORKSPACE_ID, adminContext, adminMember,
  deletionContext, parameters, after, result, actorRow, containerRow, updatedRow,
};
