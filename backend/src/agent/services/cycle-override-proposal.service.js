const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, cycleOverrideSelectionSchema, cycleOverrideContextSchema, cycleOverrideArgumentsSchema, cycleOverrideResultSchema,
  cycleOverrideParametersFromArgs, cycleOverrideAfter, cycleOverrideResultMatches, CYCLE_OVERRIDE_SUMMARY, SECONDARY_CONFIRMATION,
  proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const overrideCycleDefinition = Object.freeze({
  name: 'override_cycle', tier: 4, minRole: 'admin',
  description: 'Propose one override on the one upcoming or open cycle of an active recurring pool explicitly selected for this message. Admin only. override_type is pause_pool (cycle-wide: the selected cycle becomes skipped; only when NO participant is selected and nobody has a confirmed or resolved payment in it), skip_member (the one selected participant\'s target for that cycle is removed and not replaced; only when a participant is selected and has not paid in that cycle) or adjust_target (the selected participant\'s cycle target is replaced by amount, positive with at most two decimals, in the workspace base currency with the same due date; only when a participant is selected). amount is required for adjust_target and forbidden otherwise. reason is required (1-500 characters) and is stored on the override and shown on the card; ask for it when missing. The participant, cycle and pool come only from the explicit selection and are never supplied. The currency is always the workspace base currency. The card shows the stored previous target exactly as it is and the exact new target (or none), and states each override\'s real effect; a pause keeps the cycle\'s existing member targets and ledger entries. It never creates a target for a cycle that has none, never changes the base target (use set_target), ledger entries, payments, other cycles or other members, and never claims an already-generated target changed unless the card says so. Pausing cannot be undone from chat. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the cycle or participant, approve or confirm. Foreign-currency overrides and target-history or cycle-target reads are unavailable.',
  parameterSchema: cycleOverrideArgumentsSchema,
});
const definitions = Object.freeze([overrideCycleDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can apply this override');
  }
}
async function readSelection({ context, containerId, cycleId, participantId }) {
  assertAgentContext(context, 'admin');
  const target = cycleOverrideSelectionSchema.safeParse({ container_id: containerId, cycle_id: cycleId,
    ...(participantId ? { participant_id: participantId } : {}) });
  if (!target.success) throw new ValidationError('Invalid cycle selection');
  const participants = require('../../services/participant.service');
  const selected = cycleOverrideContextSchema.safeParse(await participants.getCycleOverrideContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, cycleId: target.data.cycle_id,
    participantId: target.data.participant_id ?? null, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container_id !== target.data.container_id || selected.data.cycle.cycle_id !== target.data.cycle_id
      || (selected.data.participant?.participant_id ?? null) !== (target.data.participant_id ?? null)) {
    throw new AppError('Cycle information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectCycleOverride({ context, containerId, cycleId, participantId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, cycleId, participantId });
  return Object.freeze({ ...selected, cycle: Object.freeze(selected.cycle),
    participant: selected.participant === null ? null
      : Object.freeze({ ...selected.participant, current_target: Object.freeze(selected.participant.current_target) }) });
}
function parseOverride(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== overrideCycleDefinition.name) throw new ValidationError('Invalid cycle override proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = cycleOverrideContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id, cycleId: expected.cycle.cycle_id,
      participantId: expected.participant?.participant_id ?? null });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Cycle eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The cycle, participant or stored target changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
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
    throw new ValidationError('This override is too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = cycleOverrideContextSchema.safeParse(selection);
  const requested = cycleOverrideArgumentsSchema.safeParse(args);
  if (!getDefinition(tool) || !selected.success || !requested.success) {
    throw new ValidationError('An explicitly selected cycle, a valid override and a reason are required');
  }
  assertSelection(context, selected.data);
  const parameters = cycleOverrideParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: CYCLE_OVERRIDE_SUMMARY, parameters,
    before: selected.data, after: cycleOverrideAfter(selected.data, parameters),
    secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseOverride(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseOverride(proposal);
  assertSelection(context, parsed.before);
  const participants = require('../../services/participant.service');
  const result = cycleOverrideResultSchema.safeParse(await participants.applyReviewedCycleOverride({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, cycleId: parsed.parameters.cycle_id,
    participantId: parsed.parameters.participant_id, expected: parsed.before, parameters: parsed.parameters, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !cycleOverrideResultMatches(parsed, result.data)) {
    throw new AppError('The cycle override result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container_cycle', targetId: proposal.parameters.cycle_id });
const getStatusTarget = (proposal) => ({
  container_id: proposal.parameters.container_id, cycle_id: proposal.parameters.cycle_id, participant_id: proposal.parameters.participant_id });

module.exports = { definitions, overrideCycleDefinition, getDefinition, selectCycleOverride,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
