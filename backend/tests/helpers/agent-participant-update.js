const { context } = require('./agent-proposal');

const CONTAINER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PARTICIPANT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MEMBER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const REVIEWED_TIME = '2026-11-15T12:00:00.000Z';
const ADDED_AT = '2026-11-10T09:00:00.000Z';

// Independent fixtures: expected values are kept separate from the production builders.
const updateParticipantRow = (overrides = {}) => ({
  participant_id: PARTICIPANT_ID, workspace_member_id: MEMBER_ID, display_name: 'Chika Okafor', selected_member_role: 'member',
  selected_member_proxy: false, money_enabled: false, tasks_enabled: false, role: null, notes: null,
  exclude_from_public: false, added_at: ADDED_AT, ...overrides,
});
const updateContext = (overrides = {}, participant = {}) => ({
  workspace_id: context().workspace.id, actor_member_id: context().member.id, member_role: 'admin',
  container_id: CONTAINER_ID, container_name: 'Family meeting', container_type: 'event', container_status: 'active',
  enable_money: true, enable_tasks: true, container_updated_at: REVIEWED_TIME,
  participant: updateParticipantRow(participant), open_task_count: 0, paid_entry_count: 0, ...overrides,
});
const updateAfterState = (overrides = {}) => ({
  participant_id: PARTICIPANT_ID, container_id: CONTAINER_ID, workspace_member_id: MEMBER_ID, money_enabled: false,
  tasks_enabled: false, role: null, notes: null, exclude_from_public: false, ...overrides,
});

module.exports = { CONTAINER_ID, PARTICIPANT_ID, MEMBER_ID, REVIEWED_TIME, ADDED_AT, updateParticipantRow, updateContext, updateAfterState };
