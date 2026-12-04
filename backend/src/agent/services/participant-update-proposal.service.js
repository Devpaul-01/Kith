const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, participantUpdateTargetSchema, participantUpdateContextSchema, participantUpdateArgumentsSchema,
  participantUpdateResultSchema, participantUpdateParametersFromArgs, participantUpdateAfter, participantUpdateResultMatches,
  PARTICIPANT_UPDATE_SUMMARY, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const updateParticipantDefinition = Object.freeze({
  name: 'update_participant', tier: 3, minRole: 'admin',
  description: 'Propose changing the one existing container participant explicitly selected for this message (a participant row in an active event or recurring container whose workspace member is active). Supply only what the admin asked to change and never repeat unchanged values. Editable: money_enabled and tasks_enabled (true or false; true needs the container feature enabled; money tracking cannot be turned off while the participant has confirmed ledger entries, and task tracking cannot be turned off while the participant has open assigned tasks; both counts are in the selection), role (a display label up to 80 characters) and notes (up to 500 characters); role and notes can be cleared with null. A participant role label is only a label: it never changes the member\'s workspace role or authority. Public-exposure settings (exclude_from_public), the member, the container, targets, amounts and due dates are unavailable and never changed by this tool. The card shows the current and the complete new participant row and binds the exact reviewed row; if it changes before execution the proposal becomes stale. This requests approval only; the separate approval endpoint applies it. Other selections, history, search candidates and IDs in prose cannot choose the participant.',
  parameterSchema: participantUpdateArgumentsSchema,
});
const definitions = Object.freeze([updateParticipantDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can update this participant');
  }
}
async function readSelection({ context, containerId, participantId }) {
  assertAgentContext(context, 'admin');
  const target = participantUpdateTargetSchema.safeParse({ container_id: containerId, participant_id: participantId });
  if (!target.success) throw new ValidationError('Invalid participant update selection');
  const participants = require('../../services/participant.service');
  const selected = participantUpdateContextSchema.safeParse(await participants.getParticipantUpdateContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, participantId: target.data.participant_id,
    callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container_id !== target.data.container_id
      || selected.data.participant.participant_id !== target.data.participant_id) {
    throw new AppError('Participant update information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectParticipantUpdate({ context, containerId, participantId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, participantId });
  return Object.freeze({ ...selected, participant: Object.freeze(selected.participant) });
}
function parseUpdate(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== updateParticipantDefinition.name) throw new ValidationError('Invalid participant update proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = participantUpdateContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id, participantId: expected.participant.participant_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Participant eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The participant or container changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    auditIds: Object.fromEntries(['proposed', 'approved', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: proposal.after,
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('These participant changes are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = participantUpdateContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !participantUpdateArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected participant and at least one valid change are required');
  }
  assertSelection(context, selected.data);
  const parameters = participantUpdateParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 3, summary: PARTICIPANT_UPDATE_SUMMARY, parameters,
    before: selected.data, after: participantUpdateAfter(selected.data, parameters), expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseUpdate(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseUpdate(proposal);
  assertSelection(context, parsed.before);
  const { container_id: containerId, participant_id: participantId, ...changes } = parsed.parameters;
  const participants = require('../../services/participant.service');
  const result = participantUpdateResultSchema.safeParse(await participants.updateReviewedParticipant({
    workspaceId: context.workspace.id, containerId, participantId, expected: parsed.before, changes, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !participantUpdateResultMatches(parsed, result.data)) {
    throw new AppError('The participant update result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container', targetId: proposal.parameters.container_id });
const getStatusTarget = (proposal) => ({
  container_id: proposal.parameters.container_id, participant_id: proposal.parameters.participant_id });

module.exports = { definitions, updateParticipantDefinition, getDefinition, selectParticipantUpdate,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
