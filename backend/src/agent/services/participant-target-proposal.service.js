const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertTargetDueDateNotPast } = require('../../validators/participant-target.validator');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, targetSetSelectionSchema, targetSetContextSchema, targetSetArgumentsSchema, targetSetResultSchema,
  targetSetParametersFromArgs, targetSetAfter, targetSetResultMatches, TARGET_SET_SUMMARY, SECONDARY_CONFIRMATION,
  proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const setTargetDefinition = Object.freeze({
  name: 'set_target', tier: 4, minRole: 'admin',
  description: 'Propose setting the contribution target of the one money-enabled participant explicitly selected for this message (an active member in an active event or recurring container with money tracking). Admin only. Supply only the requested amount (positive, at most two decimals) and, if asked, a due_date (YYYY-MM-DD, today or later, or null for none); clarify a missing or ambiguous amount. The currency is always the workspace base currency and is never supplied: targets in other currencies cannot be set or converted. The card shows the stored previous base target exactly as it is (amount, currency, due date, or none) and the exact new target. For a recurring pool it replaces only the base target that is copied into cycles generated AFTER approval; per-cycle targets that already exist are not changed, and the card states how many there are. Never claim an already-generated cycle target changed. It does not change ledger entries, payments or amounts owed. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the participant, approve or confirm. Bulk targets, target removal, cycle overrides and foreign-currency targets are unavailable.',
  parameterSchema: targetSetArgumentsSchema,
});
const definitions = Object.freeze([setTargetDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can set this target');
  }
}
async function readSelection({ context, containerId, participantId }) {
  assertAgentContext(context, 'admin');
  const target = targetSetSelectionSchema.safeParse({ container_id: containerId, participant_id: participantId });
  if (!target.success) throw new ValidationError('Invalid target selection');
  const participants = require('../../services/participant.service');
  const selected = targetSetContextSchema.safeParse(await participants.getTargetSetContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, participantId: target.data.participant_id,
    callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container_id !== target.data.container_id
      || selected.data.participant.participant_id !== target.data.participant_id) {
    throw new AppError('Target information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectTargetSet({ context, containerId, participantId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, participantId });
  return Object.freeze({ ...selected, participant: Object.freeze(selected.participant),
    current_target: selected.current_target === null ? null : Object.freeze(selected.current_target) });
}
function parseTarget(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== setTargetDefinition.name) throw new ValidationError('Invalid target proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = targetSetContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id, participantId: expected.participant.participant_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Target eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The participant, container or stored target changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999Z';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: maxTimestamp },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: proposal.after,
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('This target is too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = targetSetContextSchema.safeParse(selection);
  const requested = targetSetArgumentsSchema.safeParse(args);
  if (!getDefinition(tool) || !selected.success || !requested.success) {
    throw new ValidationError('An explicitly selected participant and a valid target amount are required');
  }
  assertSelection(context, selected.data);
  assertTargetDueDateNotPast(requested.data.due_date ?? null);
  const parameters = targetSetParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: TARGET_SET_SUMMARY, parameters,
    before: selected.data, after: targetSetAfter(selected.data, parameters),
    secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseTarget(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseTarget(proposal);
  assertSelection(context, parsed.before);
  const participants = require('../../services/participant.service');
  const result = targetSetResultSchema.safeParse(await participants.setReviewedTarget({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, participantId: parsed.parameters.participant_id,
    expected: parsed.before, parameters: parsed.parameters, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !targetSetResultMatches(parsed, result.data)) {
    throw new AppError('The target result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container', targetId: proposal.parameters.container_id });
const getStatusTarget = (proposal) => ({
  container_id: proposal.parameters.container_id, participant_id: proposal.parameters.participant_id });

module.exports = { definitions, setTargetDefinition, getDefinition, selectTargetSet,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
