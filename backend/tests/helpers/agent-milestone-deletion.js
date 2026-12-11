const { context } = require('./agent-proposal');
const participantAddition = require('./agent-participant-addition');

const MILESTONE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PROPOSAL_ID = '66666666-6666-4666-8666-666666666666';
const CREATED_TIME = '2026-10-01T09:00:00.000Z';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const EXECUTION_TIME = '2026-12-10T12:00:00.000Z';
const UPDATED_TIME = '2026-12-10T12:00:00.250Z';
const ACTOR_ID = context().member.id;
const WORKSPACE_ID = context().workspace.id;
const adminContext = participantAddition.adminContext;
const adminMember = participantAddition.adminMember;

// Independent fixtures: expected values are kept separate from the production builders.
const deletionContext = (milestone = {}, changes = {}) => ({
  workspace_id: WORKSPACE_ID, actor_member_id: ACTOR_ID, member_role: 'admin',
  milestone: { milestone_id: MILESTONE_ID, title: 'Grandma 90th birthday', milestone_date: '2026-09-12', milestone_type: 'birth',
    created_at: CREATED_TIME, updated_at: REVIEWED_TIME, ...milestone },
  ...changes,
});
const parameters = (overrides = {}) => ({ milestone_id: MILESTONE_ID, ...overrides });
const after = (milestone = {}, effects = {}) => ({
  milestone: { milestone_id: MILESTONE_ID, title: 'Grandma 90th birthday', milestone_date: '2026-09-12', milestone_type: 'birth',
    milestone_record: 'deleted', deleted_at: 'on_approval', updated_at: 'on_approval', ...milestone },
  effects: {
    deletion: 'soft_delete', hard_delete: 'not_performed', visibility: 'hidden_from_timeline_and_dashboard', photos: 'left_in_place',
    containers: 'unchanged', notification: 'none', audit_history: 'preserved', ...effects,
  },
});
const result = (overrides = {}) => ({ milestone_id: MILESTONE_ID, deleted_at: EXECUTION_TIME, updated_at: UPDATED_TIME, ...overrides });

// Stored rows as the database returns them.
const workspaceRow = (overrides = {}) => ({ id: WORKSPACE_ID, deleted_at: null, ...overrides });
const actorRow = (overrides = {}) => ({
  id: ACTOR_ID, workspace_id: WORKSPACE_ID, user_id: context().userId, role: 'admin', is_active: true, is_proxy: false,
  deleted_at: null, ...overrides,
});
// What the existing metadata-only detail read returns.
const milestoneRow = (overrides = {}) => ({
  id: MILESTONE_ID, title: 'Grandma 90th birthday', description: 'PRIVATE family notes', milestone_date: '2026-09-12', milestone_type: 'birth',
  created_at: CREATED_TIME, updated_at: REVIEWED_TIME, ...overrides,
});
// What the conditional update returns.
const updatedRow = (overrides = {}) => ({ id: MILESTONE_ID, workspace_id: WORKSPACE_ID, deleted_at: EXECUTION_TIME, updated_at: UPDATED_TIME, ...overrides });

module.exports = {
  MILESTONE_ID, PROPOSAL_ID, CREATED_TIME, REVIEWED_TIME, EXECUTION_TIME, UPDATED_TIME, ACTOR_ID, WORKSPACE_ID, adminContext, adminMember,
  deletionContext, parameters, after, result, workspaceRow, actorRow, milestoneRow, updatedRow,
};
