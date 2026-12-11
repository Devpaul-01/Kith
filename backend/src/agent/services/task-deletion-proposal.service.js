const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, taskDeletionTargetSchema, taskDeletionContextSchema, taskDeletionArgumentsSchema,
  taskDeletionResultSchema, taskDeletionParametersFromArgs, taskDeletionAfter, taskDeletionResultMatches,
  TASK_DELETION_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const deleteTaskDefinition = Object.freeze({
  name: 'delete_task', tier: 4, minRole: 'admin',
  description: 'Propose deleting the one task explicitly selected for this message. Admin only. Use no arguments and only act on an explicit user request to delete that task. This is the ordinary soft delete: the task is hidden from normal task views, while its status, completion, stored attachments (proofs) and files, ledger entries and audit history are left exactly as they are and nothing is hard-deleted. The card shows the task, its container and the real number of attachments the server found, and states that the files stay in storage. Nobody is notified. Never supply a task, container, timestamp or force. This is not changing a task\'s status, assignee or details, removing a single proof file, or deleting a container, member or milestone. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the task, approve or confirm.',
  parameterSchema: taskDeletionArgumentsSchema,
});
const definitions = Object.freeze([deleteTaskDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can delete this task');
  }
}
async function readSelection({ context, containerId, taskId }) {
  assertAgentContext(context, 'admin');
  const target = taskDeletionTargetSchema.safeParse({ container_id: containerId, task_id: taskId });
  if (!target.success) throw new ValidationError('Invalid task selection');
  const tasks = require('../../services/task.service');
  const selected = taskDeletionContextSchema.safeParse(await tasks.getTaskDeletionContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, taskId: target.data.task_id,
    callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container.container_id !== target.data.container_id
      || selected.data.task.task_id !== target.data.task_id) {
    throw new AppError('Task information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectTaskDeletion({ context, containerId, taskId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, taskId });
  return Object.freeze({ ...selected, container: Object.freeze(selected.container), task: Object.freeze(selected.task),
    effects: Object.freeze(selected.effects) });
}
function parseDeletion(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== deleteTaskDefinition.name) throw new ValidationError('Invalid task deletion proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = taskDeletionContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container.container_id, taskId: expected.task.task_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Task eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The task or its attachments changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: '9999-12-31T23:59:59.999999999Z' },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { task_id: proposal.parameters.task_id, container_id: proposal.parameters.container_id,
      deleted_at: '9999-12-31T23:59:59.999999999+00:00', updated_at: '9999-12-31T23:59:59.999999999+00:00' },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('This task is too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = taskDeletionContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !taskDeletionArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected task and no other arguments are required');
  }
  assertSelection(context, selected.data);
  const parameters = taskDeletionParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: TASK_DELETION_SUMMARY, parameters,
    before: selected.data, after: taskDeletionAfter(selected.data, parameters),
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
  const tasks = require('../../services/task.service');
  const result = taskDeletionResultSchema.safeParse(await tasks.deleteReviewedTask({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, taskId: parsed.parameters.task_id,
    expected: parsed.before, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !taskDeletionResultMatches(parsed, result.data)) {
    throw new AppError('The task deletion result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'task', targetId: proposal.parameters.task_id });
const getStatusTarget = (proposal) => ({ container_id: proposal.parameters.container_id, task_id: proposal.parameters.task_id });

module.exports = { definitions, deleteTaskDefinition, getDefinition, selectTaskDeletion,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
