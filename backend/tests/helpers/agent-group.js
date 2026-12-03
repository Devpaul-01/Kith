const { context } = require('./agent-proposal');
const { adminContext, adminMember } = require('./agent-ledger-confirmation');

const GROUP_ID = '55555555-5555-4555-8555-555555555555';
const M1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const M2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const M3 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const CREATED_AT = '2026-11-01T10:00:00.000Z';
const UPDATED_AT = '2026-11-10T10:00:00.000Z';
const NEW_AT = '2026-11-20T10:00:00.000Z';
const workspaceId = () => adminContext().workspace.id;
const actorId = () => adminContext().member.id;

const groupMember = (id, overrides = {}) => ({
  id, display_name: `Member ${id.slice(-1)}`, role: 'member', is_proxy: false, is_active: true, ...overrides,
});
const memberRow = (id, overrides = {}) => ({ ...groupMember(id), workspace_id: workspaceId(), ...overrides });

const creationContext = (ids = [M1, M2], overrides = {}) => ({
  workspace_id: workspaceId(), actor_member_id: actorId(), member_role: 'admin',
  members: ids.map((id) => groupMember(id)), ...overrides,
});
const groupContext = (overrides = {}) => ({
  workspace_id: workspaceId(), actor_member_id: actorId(), member_role: 'admin', group_id: GROUP_ID, name: 'Elders',
  description: 'Senior family members', created_by: actorId(), created_at: CREATED_AT, updated_at: UPDATED_AT,
  member_count: 4, ...overrides,
});
const membersContext = ({ ids = [M1, M2], already = [], overrides = {} } = {}) => ({
  ...groupContext(), members: ids.map((id) => ({ ...groupMember(id), already_in_group: already.includes(id) })), ...overrides,
});
const groupRow = (overrides = {}) => ({
  id: GROUP_ID, workspace_id: workspaceId(), name: 'Elders', description: 'Senior family members',
  created_by: actorId(), created_at: CREATED_AT, updated_at: UPDATED_AT, ...overrides,
});

const creationParameters = (ids = [M1, M2], overrides = {}) => ({ name: 'Cousins', description: 'Cousins in Lagos', member_ids: ids, ...overrides });
const creationPlan = (ids = [M1, M2], overrides = {}) => ({
  workspace_id: workspaceId(), name: 'Cousins', description: 'Cousins in Lagos', created_by: actorId(),
  member_ids: ids, initial_member_count: ids.length, ...overrides,
});
const creationResult = (id, ids = [M1, M2], overrides = {}) => ({ ...creationPlan(ids), group_id: id, created_at: NEW_AT, ...overrides });
const updateParameters = (overrides = {}) => ({ group_id: GROUP_ID, name: 'Elders Council', ...overrides });
const updatePlan = (overrides = {}) => ({
  group_id: GROUP_ID, changed_fields: ['name'], after: { name: 'Elders Council', description: 'Senior family members' }, ...overrides,
});
const updateResult = (overrides = {}) => ({ ...updatePlan(), updated_at: NEW_AT, ...overrides });
const membersParameters = (ids = [M1, M2]) => ({ group_id: GROUP_ID, member_ids: ids });
const membersPlan = ({ ids = [M1, M2], already = 0 } = {}) => ({
  group_id: GROUP_ID, member_ids: ids, to_add_count: ids.length - already, already_in_group_count: already,
});
const membersResult = ({ ids = [M1, M2], added = ids.length } = {}) => ({
  group_id: GROUP_ID, member_ids: ids, added_count: added, already_in_group_count: ids.length - added,
});

module.exports = {
  GROUP_ID, M1, M2, M3, CREATED_AT, UPDATED_AT, NEW_AT, adminContext, adminMember, context,
  groupMember, memberRow, creationContext, groupContext, membersContext, groupRow,
  creationParameters, creationPlan, creationResult, updateParameters, updatePlan, updateResult,
  membersParameters, membersPlan, membersResult,
};
