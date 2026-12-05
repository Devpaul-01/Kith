const { OTHER_ID } = require('./agent-proposal');
const { adminContext, adminMember, GROUP_ID, groupContext, groupRow, NEW_AT } = require('./agent-group');

const INVITE_ID = '66666666-6666-4666-8666-666666666666';
const CREATED_AT = '2026-11-01T10:00:00.000Z';
const FUTURE = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
const PAST = '2026-11-02T10:00:00.000Z';
const workspaceId = () => adminContext().workspace.id;
const actorId = () => adminContext().member.id;

const inviteContext = (overrides = {}) => ({
  workspace_id: workspaceId(), actor_member_id: actorId(), member_role: 'admin', invite_id: INVITE_ID,
  created_by: OTHER_ID, created_by_name: 'Emeka', created_at: CREATED_AT, expires_at: FUTURE, status: 'available', ...overrides,
});
// The row as the service reads it: the token column is never selected.
const inviteRow = (overrides = {}) => ({
  id: INVITE_ID, workspace_id: workspaceId(), created_by: OTHER_ID, created_at: CREATED_AT, expires_at: FUTURE, used_at: null, ...overrides,
});
const invitePlan = (overrides = {}) => ({
  invite_id: INVITE_ID, workspace_id: workspaceId(), created_by: OTHER_ID, status_before: 'available', revoked: true, ...overrides,
});
const groupDeletionPlan = (overrides = {}) => ({
  group_id: GROUP_ID, workspace_id: workspaceId(), name: 'Elders', memberships_at_review: 4, deleted: true, ...overrides,
});

module.exports = {
  INVITE_ID, FUTURE, PAST, CREATED_AT, NEW_AT, GROUP_ID, OTHER_ID, adminContext, adminMember, groupContext, groupRow,
  inviteContext, inviteRow, invitePlan, groupDeletionPlan,
};

// ── create_invite fixtures ────────────────────────────────────────────────
const inviteCreationContext = (overrides = {}) => ({
  workspace_id: adminContext().workspace.id, actor_member_id: adminContext().member.id, member_role: 'admin', validity_days: 7, ...overrides,
});
const inviteCreationPlan = (overrides = {}) => ({
  workspace_id: adminContext().workspace.id, created_by: adminContext().member.id, expires_in_days: 7, link_shown_once: true, ...overrides,
});
const SEVEN_DAYS = 7 * 24 * 3600 * 1000;
const createdInviteRow = (overrides = {}) => {
  const createdAt = new Date().toISOString();
  return { id: INVITE_ID, workspace_id: adminContext().workspace.id, created_by: adminContext().member.id, created_at: createdAt,
    expires_at: new Date(Date.parse(createdAt) + SEVEN_DAYS).toISOString(), used_at: null, ...overrides };
};
const inviteCreationResult = (overrides = {}) => ({
  ...inviteCreationPlan(), invite_id: INVITE_ID, expires_at: new Date(Date.now() + SEVEN_DAYS).toISOString(), ...overrides,
});
module.exports.inviteCreationContext = inviteCreationContext;
module.exports.inviteCreationPlan = inviteCreationPlan;
module.exports.createdInviteRow = createdInviteRow;
module.exports.inviteCreationResult = inviteCreationResult;
