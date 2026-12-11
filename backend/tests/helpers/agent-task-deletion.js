const { context } = require('./agent-proposal');
const participantAddition = require('./agent-participant-addition');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TASK_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ASSIGNEE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PROPOSAL_ID = '55555555-5555-4555-8555-555555555555';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const EXECUTION_TIME = '2026-12-10T12:00:00.000Z';
const UPDATED_TIME = '2026-12-10T12:00:00.250Z';
const ACTOR_ID = context().member.id;
const WORKSPACE_ID = context().workspace.id;
const adminContext = participantAddition.adminContext;
const adminMember = participantAddition.adminMember;

// Independent fixtures: expected values are kept separate from the production builders.
const deletionContext = (container = {}, task = {}, effects = {}, changes = {}) => ({
  workspace_id: WORKSPACE_ID, actor_member_id: ACTOR_ID, member_role: 'admin',
  container: { container_id: CONTAINER_ID, name: 'Family savings pool', status: 'active', ...container },
  task: { task_id: TASK_ID, title: 'Collect receipts', assigned_to: ASSIGNEE_ID, status: 'in_progress', due_date: '2026-12-20',
    completed_at: null, admin_confirmed_at: null, updated_at: REVIEWED_TIME, ...task },
  effects: { attachment_count: 3, ...effects },
  ...changes,
});
const parameters = (overrides = {}) => ({ container_id: CONTAINER_ID, task_id: TASK_ID, ...overrides });
const after = (task = {}, effects = {}) => ({
  task: { task_id: TASK_ID, container_id: CONTAINER_ID, container_name: 'Family savings pool', title: 'Collect receipts', status: 'in_progress',
    task_record: 'deleted', deleted_at: 'on_approval', updated_at: 'on_approval', ...task },
  effects: {
    deletion: 'soft_delete', hard_delete: 'not_performed', visibility: 'hidden_from_task_views',
    attachments: { attachment_count: 3, files: 'retained_in_storage' }, status_and_completion: 'unchanged', notification: 'none',
    ledger_entries: 'unchanged', audit_history: 'preserved', ...effects,
  },
});
const result = (overrides = {}) => ({ task_id: TASK_ID, container_id: CONTAINER_ID, deleted_at: EXECUTION_TIME, updated_at: UPDATED_TIME, ...overrides });

// Stored rows as the database returns them.
const workspaceRow = (overrides = {}) => ({ id: WORKSPACE_ID, deleted_at: null, ...overrides });
const actorRow = (overrides = {}) => ({
  id: ACTOR_ID, workspace_id: WORKSPACE_ID, user_id: context().userId, role: 'admin', is_active: true, is_proxy: false,
  deleted_at: null, ...overrides,
});
const containerRow = (overrides = {}) => ({
  id: CONTAINER_ID, workspace_id: WORKSPACE_ID, name: 'Family savings pool', status: 'active', deleted_at: null, ...overrides,
});
const proofs = (n = 3) => Array.from({ length: n }, (_, i) => ({ path: `PRIVATE/proof-${i}.png`, name: `PRIVATE-${i}.png` }));
const taskRow = (overrides = {}) => ({
  id: TASK_ID, container_id: CONTAINER_ID, title: 'Collect receipts', assigned_to: ASSIGNEE_ID, status: 'in_progress', due_date: '2026-12-20',
  completed_at: null, admin_confirmed_at: null, proofs: proofs(3), deleted_at: null, updated_at: REVIEWED_TIME, ...overrides,
});
// What the conditional update returns.
const updatedRow = (overrides = {}) => ({ id: TASK_ID, container_id: CONTAINER_ID, deleted_at: EXECUTION_TIME, updated_at: UPDATED_TIME, ...overrides });

module.exports = {
  CONTAINER_ID, TASK_ID, ASSIGNEE_ID, PROPOSAL_ID, REVIEWED_TIME, EXECUTION_TIME, UPDATED_TIME, ACTOR_ID, WORKSPACE_ID, adminContext, adminMember,
  deletionContext, parameters, after, result, workspaceRow, actorRow, containerRow, proofs, taskRow, updatedRow,
};
