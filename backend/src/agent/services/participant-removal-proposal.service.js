const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, participantRemovalTargetSchema, participantRemovalContextSchema, participantRemovalArgumentsSchema,
  participantRemovalResultSchema, participantRemovalParametersFromArgs, participantRemovalAfter, participantRemovalResultMatches,
  PARTICIPANT_REMOVAL_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const removeParticipantDefinition = Object.freeze({
  name: 'remove_participant', tier: 4, minRole: 'admin',
  description: 'Propose removing the one participant explicitly selected for this message from its container. Admin only. Use no arguments and only act on an explicit user request to remove that participant. The card shows the participant, the container, the real counts the server found and states exactly what happens: the participant row is removed (the person stays a workspace member and nobody is notified); their ledger entries, tasks and audit history are preserved, but their contribution target history and cycle carry-forward records are permanently deleted with the participant and the card shows how many. A participant with any confirmed or resolved ledger entry in the container cannot be removed. Never supply a container, participant, member or timestamp. This is not changing a participant\'s flags or role, deleting a workspace member or deleting a task. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the participant, approve or confirm.',
  parameterSchema: participantRemovalArgumentsSchema,
});
const definitions = Object.freeze([removeParticipantDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can remove this participant');
  }
}
async function readSelection({ context, containerId, participantId }) {
  assertAgentContext(context, 'admin');
  const target = participantRemovalTargetSchema.safeParse({ container_id: containerId, participant_id: participantId });
  if (!target.success) throw new ValidationError('Invalid participant selection');
  const participants = require('../../services/participant.service');
  const selected = participantRemovalContextSchema.safeParse(await participants.getParticipantRemovalContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, participantId: target.data.participant_id,
    callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container.container_id !== target.data.container_id
      || selected.data.participant.participant_id !== target.data.participant_id) {
    throw new AppError('Participant information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectParticipantRemoval({ context, containerId, participantId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, participantId });
  return Object.freeze({ ...selected, container: Object.freeze(selected.container),
    participant: Object.freeze(selected.participant), effects: Object.freeze(selected.effects) });
}
function parseRemoval(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== removeParticipantDefinition.name) throw new ValidationError('Invalid participant removal proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = participantRemovalContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container.container_id,
      participantId: expected.participant.participant_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Participant eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The participant or its counts changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: '9999-12-31T23:59:59.999999999Z' },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { container_id: proposal.parameters.container_id, participant_id: proposal.parameters.participant_id,
      workspace_member_id: proposal.after.participant.workspace_member_id },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('This participant is too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = participantRemovalContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !participantRemovalArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected participant and no other arguments are required');
  }
  assertSelection(context, selected.data);
  const parameters = participantRemovalParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: PARTICIPANT_REMOVAL_SUMMARY, parameters,
    before: selected.data, after: participantRemovalAfter(selected.data, parameters),
    secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseRemoval(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseRemoval(proposal);
  assertSelection(context, parsed.before);
  const participants = require('../../services/participant.service');
  const result = participantRemovalResultSchema.safeParse(await participants.removeReviewedParticipant({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, participantId: parsed.parameters.participant_id,
    expected: parsed.before, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !participantRemovalResultMatches(parsed, result.data)) {
    throw new AppError('The participant removal result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container', targetId: proposal.parameters.container_id });
const getStatusTarget = (proposal) => ({ container_id: proposal.parameters.container_id, participant_id: proposal.parameters.participant_id });

module.exports = { definitions, removeParticipantDefinition, getDefinition, selectParticipantRemoval,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
