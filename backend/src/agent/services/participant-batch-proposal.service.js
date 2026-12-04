const { AppError, BusinessRuleError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, participantBatchTargetSchema, participantBatchContextSchema, participantBatchArgumentsSchema,
  participantBatchResultSchema, participantBatchParametersFromArgs, participantBatchAfter, participantBatchResultMatches,
  PARTICIPANT_BATCH_SUMMARY, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const addParticipantsBatchDefinition = Object.freeze({
  name: 'add_participants_batch', tier: 3, minRole: 'admin',
  description: 'Propose adding the explicitly selected set of workspace members (at most 10) to the one selected active event or recurring container. Supply exactly one participants entry per selected member, using only the workspace_member_id values listed in selected_participant_additions; omit nobody and add nobody else. Per entry, optional money_enabled and tasks_enabled default to false and require the container feature to be enabled; optional role is a display label up to 80 characters and optional notes up to 500 characters. A role label never changes workspace role or authority. Contributor targets, amounts and due dates are unavailable; they need a separate approved tool. Proxy members may participate. The card shows every member and the complete new participation state. This requests approval; only the separate approval endpoint adds the members. Existing participants are never modified. Names, search candidates, IDs in prose and earlier turns cannot choose members or the container.',
  parameterSchema: participantBatchArgumentsSchema,
});
const definitions = Object.freeze([addParticipantsBatchDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can add these participants');
  }
}
async function readSelection({ context, containerId, memberIds }) {
  assertAgentContext(context, 'admin');
  const target = participantBatchTargetSchema.safeParse({ container_id: containerId, member_ids: memberIds });
  if (!target.success) throw new ValidationError('Invalid participant addition selection');
  const participants = require('../../services/participant.service');
  const selection = participantBatchContextSchema.safeParse(await participants.getParticipantBatchContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, memberIds: target.data.member_ids,
    callerId: context.member.id, userId: context.userId,
  }));
  if (!selection.success || selection.data.container_id !== target.data.container_id
      || JSON.stringify(selection.data.members.map((member) => member.workspace_member_id)) !== JSON.stringify(target.data.member_ids)) {
    throw new AppError('Participant addition information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selection.data);
  return selection.data;
}
async function selectParticipantBatch({ context, containerId, memberIds }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, memberIds });
  return Object.freeze({ ...selected, members: Object.freeze(selected.members.map((member) => Object.freeze(member))) });
}
function parseBatch(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== addParticipantsBatchDefinition.name) throw new ValidationError('Invalid participant addition proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = participantBatchContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id,
      memberIds: expected.members.map((member) => member.workspace_member_id) });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Participant addition eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed members or container changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    auditIds: Object.fromEntries(['proposed', 'approved', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { participants: proposal.after.participants.map((row) => ({ ...row, added_at: '9999-12-31T23:59:59.999999999+00:00' })) },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('These participant details are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = participantBatchContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !participantBatchArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected member set, container and one valid entry per member are required');
  }
  assertSelection(context, selected.data);
  const parameters = participantBatchParametersFromArgs(selected.data, args);
  if (parameters.participants.some((row) => (row.money_enabled && !selected.data.enable_money)
      || (row.tasks_enabled && !selected.data.enable_tasks))) {
    throw new BusinessRuleError('Participant tracking must be enabled in the selected container');
  }
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({
    id, tool, tier: 3, summary: PARTICIPANT_BATCH_SUMMARY, parameters,
    before: selected.data, after: participantBatchAfter(selected.data, parameters, id), expires_at: expiresAt,
  });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseBatch(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseBatch(proposal);
  assertSelection(context, parsed.before);
  const participants = require('../../services/participant.service');
  const result = participantBatchResultSchema.safeParse(await participants.addReviewedParticipantBatch({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, participants: parsed.parameters.participants,
    actorMemberId: context.member.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
    reviewedAddition: { userId: context.userId, proposalId: parsed.id, expected: parsed.before },
  }));
  if (!result.success || !participantBatchResultMatches(parsed, result.data)) {
    throw new AppError('The participant addition result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container', targetId: proposal.parameters.container_id });
const getStatusTarget = (proposal) => ({
  container_id: proposal.parameters.container_id,
  participant_ids: proposal.after.participants.map((row) => row.participant_id),
  workspace_member_ids: proposal.parameters.participants.map((row) => row.workspace_member_id),
});

module.exports = { definitions, addParticipantsBatchDefinition, getDefinition, selectParticipantBatch,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
