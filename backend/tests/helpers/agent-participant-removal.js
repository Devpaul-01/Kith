const { context } = require('./agent-proposal');
const participantAddition = require('./agent-participant-addition');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PARTICIPANT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MEMBER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PROPOSAL_ID = '55555555-5555-4555-8555-555555555555';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const ADDED_TIME = '2026-11-01T08:30:00.000Z';
const ACTOR_ID = context().member.id;
const WORKSPACE_ID = context().workspace.id;
const adminContext = participantAddition.adminContext;
const adminMember = participantAddition.adminMember;

// Independent fixtures: expected values are kept separate from the production builders.
const removalContext = (container = {}, participant = {}, effects = {}, changes = {}) => ({
  workspace_id: WORKSPACE_ID, actor_member_id: ACTOR_ID, member_role: 'admin',
  container: { container_id: CONTAINER_ID, name: 'Family savings pool', container_type: 'event', status: 'active',
    enable_money: true, enable_tasks: true, updated_at: REVIEWED_TIME, ...container },
  participant: { participant_id: PARTICIPANT_ID, workspace_member_id: MEMBER_ID, display_name: 'Tunde Bello',
    selected_member_role: 'member', selected_member_proxy: false, member_active: true, role: 'Treasurer',
    money_enabled: true, tasks_enabled: true, exclude_from_public: false, added_at: ADDED_TIME, ...participant },
  effects: { paid_entry_count: 0, unsettled_entry_count: 2, open_task_count: 3, target_count: 4, carry_forward_count: 1, ...effects },
  ...changes,
});
const parameters = (overrides = {}) => ({ container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, ...overrides });
const after = (participant = {}, effects = {}) => ({
  participant: { participant_id: PARTICIPANT_ID, workspace_member_id: MEMBER_ID, display_name: 'Tunde Bello', container_id: CONTAINER_ID,
    container_name: 'Family savings pool', participant_record: 'removed', ...participant },
  effects: {
    member_account: 'unchanged', paid_entry_count: 0,
    deleted_with_participant: { target_count: 4, carry_forward_count: 1, irreversible: true },
    preserved: { unsettled_entry_count: 2, open_task_count: 3, ledger_entries: 'preserved', tasks: 'preserved', audit_history: 'preserved' },
    notification: 'none', ...effects,
  },
});
const result = (overrides = {}) => ({ container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, workspace_member_id: MEMBER_ID, ...overrides });

// Stored rows as the database returns them.
const actorRow = (overrides = {}) => ({
  id: ACTOR_ID, workspace_id: WORKSPACE_ID, user_id: context().userId, role: 'admin', is_active: true, is_proxy: false,
  deleted_at: null, ...overrides,
});
const containerRow = (overrides = {}) => ({
  id: CONTAINER_ID, workspace_id: WORKSPACE_ID, name: 'Family savings pool', container_type: 'event', status: 'active',
  enable_money: true, enable_tasks: true, updated_at: REVIEWED_TIME, deleted_at: null, ...overrides,
});
const participantRow = (overrides = {}, member = {}) => ({
  id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, role: 'Treasurer', notes: 'Pays monthly',
  money_enabled: true, tasks_enabled: true, exclude_from_public: false, added_at: ADDED_TIME,
  workspace_members: { display_name: 'Tunde Bello', is_proxy: false, role: 'member', is_active: true, workspace_id: WORKSPACE_ID,
    deleted_at: null, ...member },
  ...overrides,
});
// What the conditional delete returns.
const deletedRow = (overrides = {}) => ({ id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, ...overrides });

module.exports = {
  CONTAINER_ID, PARTICIPANT_ID, MEMBER_ID, PROPOSAL_ID, REVIEWED_TIME, ADDED_TIME, ACTOR_ID, WORKSPACE_ID, adminContext, adminMember,
  removalContext, parameters, after, result, actorRow, containerRow, participantRow, deletedRow,
};
