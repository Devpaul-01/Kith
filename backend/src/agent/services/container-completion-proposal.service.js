const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, containerCompletionTargetSchema, containerCompletionContextSchema, containerCompletionArgumentsSchema,
  containerCompletionResultSchema, containerCompletionParametersFromArgs, containerCompletionAfter, containerCompletionResultMatches,
  CONTAINER_COMPLETION_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const completeContainerDefinition = Object.freeze({
  name: 'complete_container', tier: 4, minRole: 'admin',
  description: 'Propose completing the one active container explicitly selected for this message. Admin only. Supply only optional outcome_details (1-2000 characters, shown on the completed container and its milestone) and only if the user gave them. Never supply a container, member, file or timestamp. Outcome files cannot be added. The card shows the container, the real counts the server found (participants who will be notified, tasks still open and contributions still unsettled), and states that completion does not close, cancel, confirm or resolve any task, contribution or participant: it only marks the container completed with the approval-time completion time, then creates a "<name> completed" milestone and notifies the participants as best-effort follow-ups whose result the receipt reports honestly. Already completed, archived, cancelled or deleted containers, and containers that already carry completion data, are not eligible. This is not archiving, deleting or updating a container. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the container, approve or confirm.',
  parameterSchema: containerCompletionArgumentsSchema,
});
const definitions = Object.freeze([completeContainerDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can complete this container');
  }
}
async function readSelection({ context, containerId }) {
  assertAgentContext(context, 'admin');
  const target = containerCompletionTargetSchema.safeParse({ container_id: containerId });
  if (!target.success) throw new ValidationError('Invalid container selection');
  const containers = require('../../services/container.service');
  const selected = containerCompletionContextSchema.safeParse(await containers.getContainerCompletionContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container.container_id !== target.data.container_id) {
    throw new AppError('Container information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectContainerCompletion({ context, containerId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId });
  return Object.freeze({ ...selected, container: Object.freeze(selected.container), effects: Object.freeze(selected.effects) });
}
function parseCompletion(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== completeContainerDefinition.name) throw new ValidationError('Invalid container completion proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = containerCompletionContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container.container_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Container eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The container or its counts changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999+00:00';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: '9999-12-31T23:59:59.999999999Z' },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { container_id: proposal.parameters.container_id, status: 'completed', completed_at: maxTimestamp, updated_at: maxTimestamp,
      outcome_details: proposal.parameters.outcome_details,
      milestone: { milestone_id: proposal.after.effects.milestone.milestone_id, outcome: 'unconfirmed' } },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('These outcome details are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = containerCompletionContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !containerCompletionArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected active container and valid outcome details are required');
  }
  assertSelection(context, selected.data);
  const parameters = containerCompletionParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: CONTAINER_COMPLETION_SUMMARY, parameters,
    before: selected.data, after: containerCompletionAfter(selected.data, parameters, id),
    secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseCompletion(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseCompletion(proposal);
  assertSelection(context, parsed.before);
  const containers = require('../../services/container.service');
  const result = containerCompletionResultSchema.safeParse(await containers.completeReviewedContainer({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id,
    expected: parsed.before, parameters: parsed.parameters, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !containerCompletionResultMatches(parsed, result.data)) {
    throw new AppError('The container completion result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container', targetId: proposal.parameters.container_id });
const getStatusTarget = (proposal) => ({ container_id: proposal.parameters.container_id });

module.exports = { definitions, completeContainerDefinition, getDefinition, selectContainerCompletion,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
