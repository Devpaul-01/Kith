const { context } = require('./agent-proposal');
const { participantBatchId } = require('../../src/validators/participant-batch.validator');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MEMBER_B = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const MEMBER_C = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const EXECUTION_TIME = '2026-11-15T12:02:00.000Z';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const NAMES = { [MEMBER_A]: 'Chika Okafor', [MEMBER_B]: 'Dayo Bello', [MEMBER_C]: 'Efe Idowu (proxy)' };

const memberEntry = (id, overrides = {}) => ({
  workspace_member_id: id, display_name: NAMES[id] || 'Member', selected_member_role: 'member',
  selected_member_proxy: id === MEMBER_C, selected_member_updated_at: REVIEWED_TIME, ...overrides,
});
// Independent fixtures: expected values are kept separate from the production builders.
const batchContext = (overrides = {}) => ({
  workspace_id: context().workspace.id, workspace_name: 'Family', workspace_updated_at: REVIEWED_TIME,
  actor_member_id: context().member.id, member_role: 'admin',
  container_id: CONTAINER_ID, container_name: 'Family meeting', container_type: 'event',
  container_status: 'active', enable_money: true, enable_tasks: true, container_updated_at: REVIEWED_TIME,
  members: [MEMBER_A, MEMBER_B, MEMBER_C].map((id) => memberEntry(id)), ...overrides,
});
const batchEntry = (id, overrides = {}) => ({ workspace_member_id: id, money_enabled: false, tasks_enabled: false, ...overrides });
const batchArgs = (overrides = {}) => ({ participants: [MEMBER_A, MEMBER_B, MEMBER_C].map((id) => batchEntry(id)), ...overrides });
const storedRow = (id, overrides = {}) => ({
  workspace_member_id: id, money_enabled: false, tasks_enabled: false, role: null, notes: null, ...overrides,
});
const resultRow = (proposalId, id, overrides = {}) => ({
  participant_id: participantBatchId(proposalId, id), container_id: CONTAINER_ID, workspace_member_id: id,
  money_enabled: false, tasks_enabled: false, role: null, notes: null, exclude_from_public: false,
  added_by: context().member.id, added_at: EXECUTION_TIME, ...overrides,
});
const batchResult = (proposal, overrides = {}) => ({
  participants: proposal.parameters.participants.map((row) => resultRow(proposal.id, row.workspace_member_id, {
    money_enabled: row.money_enabled, tasks_enabled: row.tasks_enabled, role: row.role, notes: row.notes, ...overrides })),
});
// Native service response shape for the mocked addReviewedParticipantBatch.
const nativeBatch = (proposal, changes = {}) => batchResult(proposal, changes);

module.exports = {
  CONTAINER_ID, MEMBER_A, MEMBER_B, MEMBER_C, EXECUTION_TIME, REVIEWED_TIME, memberEntry, batchContext, batchEntry,
  batchArgs, storedRow, resultRow, batchResult, nativeBatch,
};
