const { context } = require('./agent-proposal');
const participantAddition = require('./agent-participant-addition');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TASK_ID = '14141414-1414-4414-8414-141414141414';
const ASSIGNEE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_MEMBER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const TASK_UPDATED_AT = '2026-12-01T09:30:00.000Z';
const COMPLETED_AT = '2026-12-02T08:00:00.000Z';
const CONFIRMED_AT = '2026-12-03T08:00:00.000Z';
const EXECUTION_TIME = '2026-12-07T10:00:00.000Z';
const ACTOR_ID = context().member.id;
const WORKSPACE_ID = context().workspace.id;
const adminContext = participantAddition.adminContext;
const adminMember = participantAddition.adminMember;

// Independent fixtures: expected values are kept separate from the production builders.
const taskState = (overrides = {}) => ({
  task_id: TASK_ID, title: 'Collect Q4 dues', assigned_to: ASSIGNEE_ID, status: 'in_progress', completed_at: null, completed_by: null,
  completion_note: null, admin_confirmed_at: null, admin_confirmed_by: null, admin_note: null, proof_count: 0,
  updated_at: TASK_UPDATED_AT, ...overrides,
});
const overrideContext = (task = {}, changes = {}) => ({
  workspace_id: WORKSPACE_ID, actor_member_id: ACTOR_ID, member_role: 'admin',
  container: { container_id: CONTAINER_ID, name: 'Family savings pool', status: 'active', enable_tasks: true, updated_at: REVIEWED_TIME },
  task: taskState(task), ...changes,
});
// A completed, admin-confirmed task with two proofs.
const completedTask = (overrides = {}) => ({
  status: 'completed', completed_at: COMPLETED_AT, completed_by: ASSIGNEE_ID, completion_note: 'Collected everything',
  admin_confirmed_at: CONFIRMED_AT, admin_confirmed_by: ACTOR_ID, admin_note: 'Looks good', proof_count: 2, ...overrides,
});
const completedContext = (overrides = {}) => overrideContext(completedTask(overrides));

const parameters = (overrides = {}) => ({
  container_id: CONTAINER_ID, task_id: TASK_ID, status: 'completed', completion_note: null, ...overrides,
});
const afterTask = (overrides = {}) => ({
  task_id: TASK_ID, container_id: CONTAINER_ID, title: 'Collect Q4 dues', assigned_to: ASSIGNEE_ID, status: 'completed',
  completed_at: 'on_approval', completed_by: ACTOR_ID, completion_note: null, admin_confirmed_at: null, admin_confirmed_by: null,
  admin_note: null, updated_at: 'on_approval', ...overrides,
});
const after = (task = {}, effect = {}) => ({
  task: afterTask(task),
  effect: { completion: 'set', admin_confirmation: 'unchanged', proof_count: 0, proofs: 'unchanged_unverified', ...effect },
});
const resultTask = (overrides = {}) => afterTask({ completed_at: EXECUTION_TIME, updated_at: EXECUTION_TIME, ...overrides });
const result = (overrides = {}) => ({ task: resultTask(overrides) });

// The exact reopen of completedContext(): the stored note is kept, completion and confirmation are cleared.
const reopenParameters = (overrides = {}) => parameters({ status: 'in_progress', completion_note: 'Collected everything', ...overrides });
const reopenAfter = (task = {}, effect = {}) => after({
  status: 'in_progress', completed_at: null, completed_by: null, completion_note: 'Collected everything', ...task,
}, { completion: 'cleared', admin_confirmation: 'cleared', proof_count: 2, ...effect });
const reopenResult = (overrides = {}) => ({ task: resultTask({
  status: 'in_progress', completed_at: null, completed_by: null, completion_note: 'Collected everything', ...overrides,
}) });

// The stored row as the database returns it (id instead of task_id, plus the proofs array).
const storedRow = (overrides = {}) => ({
  id: TASK_ID, container_id: CONTAINER_ID, title: 'Collect Q4 dues', assigned_to: ASSIGNEE_ID, status: 'in_progress',
  completed_at: null, completed_by: null, completion_note: null, admin_confirmed_at: null, admin_confirmed_by: null, admin_note: null,
  proofs: [], deleted_at: null, updated_at: TASK_UPDATED_AT, ...overrides,
});
const completedStoredRow = (overrides = {}) => storedRow({
  status: 'completed', completed_at: COMPLETED_AT, completed_by: ASSIGNEE_ID, completion_note: 'Collected everything',
  admin_confirmed_at: CONFIRMED_AT, admin_confirmed_by: ACTOR_ID, admin_note: 'Looks good',
  proofs: [{ url: 'https://example.test/a.jpg' }, { url: 'https://example.test/b.jpg' }], ...overrides,
});
// What the conditional update returns (no proofs, no deleted_at).
const updatedRow = (overrides = {}) => {
  const { proofs, deleted_at: deletedAt, ...columns } = storedRow({
    status: 'completed', completed_at: EXECUTION_TIME, completed_by: ACTOR_ID, updated_at: EXECUTION_TIME, ...overrides,
  });
  return columns;
};
const workspaceRow = (overrides = {}) => ({ id: WORKSPACE_ID, deleted_at: null, ...overrides });
const actorRow = (overrides = {}) => ({
  id: ACTOR_ID, workspace_id: WORKSPACE_ID, user_id: context().userId, role: 'admin', is_active: true, is_proxy: false, deleted_at: null, ...overrides,
});
const containerRow = (overrides = {}) => ({
  id: CONTAINER_ID, workspace_id: WORKSPACE_ID, name: 'Family savings pool', status: 'active', enable_tasks: true, updated_at: REVIEWED_TIME,
  deleted_at: null, ...overrides,
});

module.exports = {
  CONTAINER_ID, TASK_ID, ASSIGNEE_ID, OTHER_MEMBER_ID, REVIEWED_TIME, TASK_UPDATED_AT, COMPLETED_AT, CONFIRMED_AT, EXECUTION_TIME,
  ACTOR_ID, WORKSPACE_ID, adminContext, adminMember, taskState, overrideContext, completedTask, completedContext, parameters, afterTask,
  after, resultTask, result, reopenParameters, reopenAfter, reopenResult, storedRow, completedStoredRow, updatedRow, workspaceRow,
  actorRow, containerRow,
};
