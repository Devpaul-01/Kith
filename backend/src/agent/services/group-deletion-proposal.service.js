const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, groupTargetSchema, groupContextSchema, groupDeletionResultSchema, groupDeletionPlan,
  groupDeletionParametersFromSelection, groupDeletionResultMatches, DELETE_GROUP_SUMMARY, SECONDARY_CONFIRMATION,
  proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');
const { addGroupMembersArgumentsSchema } = require('../validators/proposal.validator');

const deleteGroupDefinition = Object.freeze({
  name: 'delete_group', tier: 4, minRole: 'admin',
  description: 'Propose permanently deleting the ONE group explicitly selected for this message. Admin only. Takes no arguments: the target comes only from the current selection, never from IDs or names in prose, searches or history. Deleting removes the group and its membership records; member accounts, containers and participants are not changed, and a deleted group cannot be restored. The full Tier 4 card shows the group name and how many memberships existed at review (a member added a moment later is removed with the group). Separate approval requires a distinct authenticated typed confirm request before execution; chat text never approves or confirms. Removing individual members is not available here.',
  parameterSchema: addGroupMembersArgumentsSchema,
});
const definitions = Object.freeze([deleteGroupDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Group deletion must use the authenticated admin and reviewed group');
  }
}
async function readSelection({ context, groupId }) {
  assertAgentContext(context, 'admin');
  const target = groupTargetSchema.safeParse({ group_id: groupId });
  if (!target.success) throw new ValidationError('Invalid group selection');
  const groups = require('../../services/group.service');
  const selected = groupContextSchema.safeParse(await groups.getGroupContext({
    workspaceId: context.workspace.id, groupId: target.data.group_id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.group_id !== target.data.group_id) {
    throw new AppError('Group information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectGroupDeletion({ context, groupId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  return Object.freeze(await readSelection({ context, groupId }));
}
function parseDeletion(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== deleteGroupDefinition.name) throw new ValidationError('Invalid group deletion proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = groupContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, groupId: expected.group_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Group eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed group or its members changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999Z';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id, conversationId: proposal.id,
    secondaryConfirmation: { token: proposal.id, confirmedAt: maxTimestamp },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed'].map((stage) => [stage, proposal.id])),
    result: proposal.after,
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('Group details are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = groupContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !addGroupMembersArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected group is required');
  }
  assertSelection(context, selected.data);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: DELETE_GROUP_SUMMARY,
    parameters: groupDeletionParametersFromSelection(selected.data), before: selected.data,
    after: groupDeletionPlan(selected.data), secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseDeletion(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseDeletion(proposal);
  assertSelection(context, parsed.before);
  const groups = require('../../services/group.service');
  const raw = await groups.deleteReviewedGroup({
    workspaceId: context.workspace.id, groupId: parsed.parameters.group_id, actorMemberId: context.member.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
    reviewedDeletion: { userId: context.userId, expected: parsed.before },
  });
  const group = raw?.group;
  const result = groupDeletionResultSchema.safeParse({
    group_id: group?.id, workspace_id: group?.workspace_id, name: group?.name,
    memberships_at_review: parsed.before.member_count, deleted: true,
  });
  if (!result.success || group.workspace_id !== context.workspace.id || !groupDeletionResultMatches(parsed, result.data)) {
    throw new AppError('The group deletion result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'group', targetId: proposal.parameters.group_id });
const getStatusTarget = (proposal) => ({ group_id: proposal.parameters.group_id });

module.exports = { definitions, deleteGroupDefinition, getDefinition, selectGroupDeletion,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
