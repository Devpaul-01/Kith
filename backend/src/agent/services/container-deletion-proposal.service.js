const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, containerDeletionTargetSchema, containerDeletionContextSchema, containerDeletionArgumentsSchema,
  containerDeletionResultSchema, containerDeletionParametersFromArgs, containerDeletionAfter, containerDeletionResultMatches,
  CONTAINER_DELETION_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const deleteContainerDefinition = Object.freeze({
  name: 'delete_container', tier: 4, minRole: 'admin',
  description: 'Propose deleting the one container explicitly selected for this message. Admin only. Use no arguments and only act on an explicit user request to delete it. The card shows the container, the real counts the server found (participants, tasks, ledger entries and how many are unsettled) and states exactly what happens: the container is soft-deleted (hidden from normal views and restorable by an admin) while its tasks, ledger entries, proofs, participants and audit history are all preserved, and nobody is notified. A container with any confirmed or resolved ledger entry cannot be deleted. Never supply a container, member or timestamp. This is not archiving or completing a container and does not remove anything permanently. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the container, approve or confirm.',
  parameterSchema: containerDeletionArgumentsSchema,
});
const definitions = Object.freeze([deleteContainerDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can delete this container');
  }
}
async function readSelection({ context, containerId }) {
  assertAgentContext(context, 'admin');
  const target = containerDeletionTargetSchema.safeParse({ container_id: containerId });
  if (!target.success) throw new ValidationError('Invalid container selection');
  const containers = require('../../services/container.service');
  const selected = containerDeletionContextSchema.safeParse(await containers.getContainerDeletionContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container.container_id !== target.data.container_id) {
    throw new AppError('Container information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectContainerDeletion({ context, containerId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId });
  return Object.freeze({ ...selected, container: Object.freeze(selected.container), effects: Object.freeze(selected.effects) });
}
function parseDeletion(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== deleteContainerDefinition.name) throw new ValidationError('Invalid container deletion proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = containerDeletionContextSchema.parse(selection);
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
    result: { container_id: proposal.parameters.container_id, status: proposal.after.container.status,
      deleted_at: maxTimestamp, updated_at: maxTimestamp },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('This container is too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = containerDeletionContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !containerDeletionArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected container and no other arguments are required');
  }
  assertSelection(context, selected.data);
  const parameters = containerDeletionParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: CONTAINER_DELETION_SUMMARY, parameters,
    before: selected.data, after: containerDeletionAfter(selected.data, parameters),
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
  const containers = require('../../services/container.service');
  const result = containerDeletionResultSchema.safeParse(await containers.deleteReviewedContainer({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id,
    expected: parsed.before, parameters: parsed.parameters, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !containerDeletionResultMatches(parsed, result.data)) {
    throw new AppError('The container deletion result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container', targetId: proposal.parameters.container_id });
const getStatusTarget = (proposal) => ({ container_id: proposal.parameters.container_id });

module.exports = { definitions, deleteContainerDefinition, getDefinition, selectContainerDeletion,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
