const { context } = require('./agent-proposal');
const participantAddition = require('./agent-participant-addition');

const MEMBER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const USER_ID = '99999999-9999-4999-8999-999999999999';
const PROPOSAL_ID = '55555555-5555-4555-8555-555555555555';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const EXECUTION_TIME = '2026-12-10T12:00:00.000Z';
const UPDATED_TIME = '2026-12-10T12:00:00.250Z';
const ACTOR_ID = context().member.id;
const WORKSPACE_ID = context().workspace.id;
const adminContext = participantAddition.adminContext;
const adminMember = participantAddition.adminMember;

// Independent fixtures: expected values are kept separate from the production builders.
const deletionContext = (member = {}, effects = {}, changes = {}) => ({
  workspace_id: WORKSPACE_ID, actor_member_id: ACTOR_ID, member_role: 'admin',
  member: { member_id: MEMBER_ID, display_name: 'Chika Okafor', role: 'member', is_proxy: false, is_active: true,
    has_linked_account: true, updated_at: REVIEWED_TIME, ...member },
  effects: { other_active_admin_count: 2, participation_count: 3, open_task_count: 4, unsettled_entry_count: 2, paid_entry_count: 5,
    managed_proxy_count: 1, ...effects },
  ...changes,
});
const parameters = (overrides = {}) => ({ member_id: MEMBER_ID, ...overrides });
const after = (member = {}, effects = {}) => ({
  member: { member_id: MEMBER_ID, display_name: 'Chika Okafor', role: 'member', is_proxy: false, member_record: 'removed', is_active: false,
    deleted_at: 'on_approval', updated_at: 'on_approval', ...member },
  effects: {
    deletion: 'soft_delete', hard_delete: 'not_performed', workspace_access: 'revoked', other_active_admin_count: 2,
    preserved: { participation_count: 3, open_task_count: 4, unsettled_entry_count: 2, paid_entry_count: 5, managed_proxy_count: 1,
      participations: 'preserved', tasks: 'preserved', ledger_entries: 'preserved', audit_history: 'preserved' },
    notification: { type: 'member_removed', recipient_count: 1, mode: 'best_effort_after_removal' },
    membership_cache: 'invalidation_requested', ...effects,
  },
});
const result = (overrides = {}) => ({ member_id: MEMBER_ID, is_active: false, deleted_at: EXECUTION_TIME, updated_at: UPDATED_TIME,
  membership_cache: 'invalidation_requested', ...overrides });

// Stored rows as the database returns them.
const actorRow = (overrides = {}) => ({
  id: ACTOR_ID, workspace_id: WORKSPACE_ID, user_id: context().userId, role: 'admin', is_active: true, is_proxy: false,
  deleted_at: null, ...overrides,
});
const memberRow = (overrides = {}) => ({
  id: MEMBER_ID, workspace_id: WORKSPACE_ID, user_id: USER_ID, role: 'member', display_name: 'Chika Okafor', is_proxy: false,
  is_active: true, updated_at: REVIEWED_TIME, deleted_at: null, ...overrides,
});
// What the conditional update returns.
const updatedRow = (overrides = {}) => ({ id: MEMBER_ID, workspace_id: WORKSPACE_ID, user_id: USER_ID, role: 'member', is_active: false,
  deleted_at: EXECUTION_TIME, updated_at: UPDATED_TIME, ...overrides });

module.exports = {
  MEMBER_ID, USER_ID, PROPOSAL_ID, REVIEWED_TIME, EXECUTION_TIME, UPDATED_TIME, ACTOR_ID, WORKSPACE_ID, adminContext, adminMember,
  deletionContext, parameters, after, result, actorRow, memberRow, updatedRow,
};
