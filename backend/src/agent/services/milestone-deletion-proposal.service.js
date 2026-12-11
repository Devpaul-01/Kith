const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, milestoneDeletionTargetSchema, milestoneDeletionContextSchema, milestoneDeletionArgumentsSchema,
  milestoneDeletionResultSchema, milestoneDeletionParametersFromArgs, milestoneDeletionAfter, milestoneDeletionResultMatches,
  MILESTONE_DELETION_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const deleteMilestoneDefinition = Object.freeze({
  name: 'delete_milestone', tier: 4, minRole: 'admin',
  description: 'Propose deleting the one milestone explicitly selected for this message. Admin only. Use no arguments and only act on an explicit user request to delete that milestone. This is the ordinary soft delete: the milestone is hidden from the timeline and dashboard, while its stored photos and files, completed containers, ledger entries and audit history are left exactly as they are and nothing is hard-deleted. The card shows the milestone\'s title, date and type; it does not show photos. Nobody is notified. Never supply a milestone, timestamp or force. This is not creating or editing a milestone, changing the timeline, or deleting a container, member or task. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the milestone, approve or confirm.',
  parameterSchema: milestoneDeletionArgumentsSchema,
});
const definitions = Object.freeze([deleteMilestoneDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can delete this milestone');
  }
}
async function readSelection({ context, milestoneId }) {
  assertAgentContext(context, 'admin');
  const target = milestoneDeletionTargetSchema.safeParse({ milestone_id: milestoneId });
  if (!target.success) throw new ValidationError('Invalid milestone selection');
  const milestones = require('../../services/milestone.service');
  const selected = milestoneDeletionContextSchema.safeParse(await milestones.getMilestoneDeletionContext({
    workspaceId: context.workspace.id, milestoneId: target.data.milestone_id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.milestone.milestone_id !== target.data.milestone_id) {
    throw new AppError('Milestone information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectMilestoneDeletion({ context, milestoneId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, milestoneId });
  return Object.freeze({ ...selected, milestone: Object.freeze(selected.milestone) });
}
function parseDeletion(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== deleteMilestoneDefinition.name) throw new ValidationError('Invalid milestone deletion proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = milestoneDeletionContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, milestoneId: expected.milestone.milestone_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Milestone eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The milestone changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: '9999-12-31T23:59:59.999999999Z' },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { milestone_id: proposal.parameters.milestone_id,
      deleted_at: '9999-12-31T23:59:59.999999999+00:00', updated_at: '9999-12-31T23:59:59.999999999+00:00' },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('This milestone is too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = milestoneDeletionContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !milestoneDeletionArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected milestone and no other arguments are required');
  }
  assertSelection(context, selected.data);
  const parameters = milestoneDeletionParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: MILESTONE_DELETION_SUMMARY, parameters,
    before: selected.data, after: milestoneDeletionAfter(selected.data, parameters),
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
  const milestones = require('../../services/milestone.service');
  const result = milestoneDeletionResultSchema.safeParse(await milestones.deleteReviewedMilestone({
    workspaceId: context.workspace.id, milestoneId: parsed.parameters.milestone_id,
    expected: parsed.before, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !milestoneDeletionResultMatches(parsed, result.data)) {
    throw new AppError('The milestone deletion result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'milestone', targetId: proposal.parameters.milestone_id });
const getStatusTarget = (proposal) => ({ milestone_id: proposal.parameters.milestone_id });

module.exports = { definitions, deleteMilestoneDefinition, getDefinition, selectMilestoneDeletion,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
