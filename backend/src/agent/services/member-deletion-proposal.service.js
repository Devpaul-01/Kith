const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, memberDeletionTargetSchema, memberDeletionContextSchema, memberDeletionArgumentsSchema,
  memberDeletionResultSchema, memberDeletionParametersFromArgs, memberDeletionAfter, memberDeletionResultMatches,
  MEMBER_DELETION_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const deleteMemberDefinition = Object.freeze({
  name: 'delete_member', tier: 4, minRole: 'admin',
  description: 'Propose removing the one workspace member explicitly selected for this message from the workspace. Admin only. Use no arguments and only act on an explicit user request to remove that member. This is the ordinary soft delete: the member loses access to the workspace and is marked removed, while their container participations, tasks, ledger entries, proofs and audit history are preserved and nothing is hard-deleted. There is no force or hard-delete option and none can be requested. The card shows the member and the real counts the server found. The last active admin cannot be removed, an admin cannot remove themselves through the agent, and a member who cannot be removed is never offered. The removed member is notified and their cached access is invalidated as best-effort follow-ups after the removal; the receipt never claims delivery. Never supply a member, role, timestamp or force. This is not changing a member\'s details, role or active state, removing a container participant or deleting a task. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the member, approve or confirm.',
  parameterSchema: memberDeletionArgumentsSchema,
});
const definitions = Object.freeze([deleteMemberDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can remove this member');
  }
}
async function readSelection({ context, memberId }) {
  assertAgentContext(context, 'admin');
  const target = memberDeletionTargetSchema.safeParse({ member_id: memberId });
  if (!target.success) throw new ValidationError('Invalid member selection');
  const members = require('../../services/member.service');
  const selected = memberDeletionContextSchema.safeParse(await members.getMemberDeletionContext({
    workspaceId: context.workspace.id, memberId: target.data.member_id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.member.member_id !== target.data.member_id) {
    throw new AppError('Member information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectMemberDeletion({ context, memberId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, memberId });
  return Object.freeze({ ...selected, member: Object.freeze(selected.member), effects: Object.freeze(selected.effects) });
}
function parseDeletion(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== deleteMemberDefinition.name) throw new ValidationError('Invalid member removal proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = memberDeletionContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, memberId: expected.member.member_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Member eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The member or its counts changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: '9999-12-31T23:59:59.999999999Z' },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { member_id: proposal.parameters.member_id, is_active: false, deleted_at: '9999-12-31T23:59:59.999999999+00:00',
      updated_at: '9999-12-31T23:59:59.999999999+00:00', membership_cache: 'invalidation_requested' },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('This member is too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = memberDeletionContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !memberDeletionArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected member and no other arguments are required');
  }
  assertSelection(context, selected.data);
  const parameters = memberDeletionParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: MEMBER_DELETION_SUMMARY, parameters,
    before: selected.data, after: memberDeletionAfter(selected.data, parameters),
    secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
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
  const members = require('../../services/member.service');
  const result = memberDeletionResultSchema.safeParse(await members.deleteReviewedMember({
    workspaceId: context.workspace.id, memberId: parsed.parameters.member_id, expected: parsed.before, proposalId: parsed.id,
    workspaceName: context.workspace.name,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !memberDeletionResultMatches(parsed, result.data)) {
    throw new AppError('The member removal result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'workspace_member', targetId: proposal.parameters.member_id });
const getStatusTarget = (proposal) => ({ member_id: proposal.parameters.member_id });

module.exports = { definitions, deleteMemberDefinition, getDefinition, selectMemberDeletion,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
