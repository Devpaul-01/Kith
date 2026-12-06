const { context } = require('./agent-proposal');
const base = require('./agent-task-creation');
const { taskBulkId } = require('../../src/validators/task-bulk-creation.validator');

const { CONTAINER_ID, ASSIGNEE_ID, EXECUTION_TIME } = base;
const MEMBER_A = ASSIGNEE_ID;
const MEMBER_B = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const PARTICIPANT_B = '99999999-9999-4999-8999-999999999999';
const PROPOSAL_ID = '12345678-1234-4234-8234-123456789abc';

const assignee = (id = MEMBER_A, overrides = {}) => (id === MEMBER_A ? base.creationAssignee(overrides)
  : base.creationAssignee({ member_id: id, display_name: 'Dayo Bello', participant_id: PARTICIPANT_B, ...overrides }));
const memberRow = (id = MEMBER_A, overrides = {}) => (id === MEMBER_A ? base.assigneeRow(overrides)
  : base.assigneeRow({ id, display_name: 'Dayo Bello', ...overrides }));
const participantRow = (id = MEMBER_A, overrides = {}) => (id === MEMBER_A ? base.participantRow(overrides)
  : base.participantRow({ id: PARTICIPANT_B, workspace_member_id: id, ...overrides }));

// Independent fixtures: expected values are kept separate from the production builders.
const { assignee: _assignee, task: _task, ...contextBase } = base.creationContext();
const bulkContext = (overrides = {}) => ({ ...contextBase, assignees: [assignee(MEMBER_A)], ...overrides });
const bulkData = (overrides = {}) => ({ title: 'Buy groceries', description: null, assigned_to: null, due_date: null, ...overrides });
const bulkArgsRow = (overrides = {}) => ({ title: 'Buy groceries', ...overrides });
const bulkArgs = (rows = [bulkArgsRow()]) => ({ tasks: rows });
const bulkParameters = (rows = [bulkData()], overrides = {}) => ({ container_id: CONTAINER_ID, tasks: rows, ...overrides });
const resultRow = (proposalId, index, data = {}, overrides = {}) => ({
  task_id: taskBulkId(proposalId, index), container_id: CONTAINER_ID, ...bulkData(data), status: 'pending',
  completed_at: null, completed_by: null, completion_note: null, proofs: [], sort_order: index,
  created_by: context().member.id, created_at: EXECUTION_TIME, updated_at: EXECUTION_TIME,
  deleted_at: null, admin_confirmed_at: null, admin_confirmed_by: null, admin_note: null, ...overrides,
});
const bulkResult = (proposalId, rows = [bulkData()], overrides = {}) => ({
  tasks: rows.map((data, index) => resultRow(proposalId, index, data, overrides)),
});
const bulkAfter = (proposalId, rows = [bulkData()]) => ({
  tasks: rows.map((data, index) => resultRow(proposalId, index, data,
    { created_at: 'on_approval', updated_at: 'on_approval' })),
});
// Stored rows as the database returns them (id instead of task_id).
const storedRows = (proposalId, rows = [bulkData()], overrides = {}) => bulkResult(proposalId, rows, overrides).tasks
  .map(({ task_id: id, ...state }) => ({ id, ...state }));

module.exports = {
  ...base, MEMBER_A, MEMBER_B, PARTICIPANT_B, PROPOSAL_ID, CONTAINER_ID, EXECUTION_TIME, assignee, memberRow,
  participantRow, bulkContext, bulkData, bulkArgsRow, bulkArgs, bulkParameters, resultRow, bulkResult, bulkAfter, storedRows,
};
