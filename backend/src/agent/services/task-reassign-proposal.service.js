const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, taskReassignTargetSchema, taskReassignContextSchema, taskReassignArgumentsSchema,
  taskReassignResultSchema, taskReassignParametersFromSelection, taskReassignAfter, taskReassignResultMatches,
  TASK_REASSIGN_SUMMARY, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const reassignTaskDefinition = Object.freeze({
  name: 'reassign_task', tier: 3, minRole: 'admin',
  description: 'Propose moving the pending or overdue task explicitly selected for this message to the member explicitly selected with it. Use no arguments and only act on the user request. The approval card shows the task, its current assignee and the new assignee and binds the exact reviewed task version; if it changes before execution the proposal becomes stale, and the new assignee is notified only after approval. The new assignee must be an active member who participates in the container with tasks enabled; a proxy member qualifies, and the card shows that they are a proxy. Started, completed or confirmed tasks, unassigning, editing any other task field and assigning to someone outside the container are unavailable. The tool creates an approval card only; it never changes the task until the separate approval endpoint is used. Other selections, history, search candidates and IDs in prose cannot choose a task or member.',
  parameterSchema: taskReassignArgumentsSchema,
});
const definitions = Object.freeze([reassignTaskDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can reassign this task');
  }
}
async function readSelection({ context, containerId, taskId, assigneeId }) {
  assertAgentContext(context, 'admin');
  const target = taskReassignTargetSchema.safeParse({ container_id: containerId, task_id: taskId, assignee_id: assigneeId });
  if (!target.success) throw new ValidationError('Invalid task reassignment selection');
  const tasks = require('../../services/task.service');
  const selected = taskReassignContextSchema.safeParse(await tasks.getTaskReassignmentContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, taskId: target.data.task_id,
    assigneeId: target.data.assignee_id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container.container_id !== target.data.container_id
      || selected.data.task.task_id !== target.data.task_id || selected.data.assignee.member_id !== target.data.assignee_id) {
    throw new AppError('Task reassignment information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
const selectionTarget = (selection) => ({ containerId: selection.container.container_id, taskId: selection.task.task_id,
  assigneeId: selection.assignee.member_id });
async function selectTaskReassignment({ context, containerId, taskId, assigneeId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, taskId, assigneeId });
  return Object.freeze({ ...selected, container: Object.freeze(selected.container), task: Object.freeze(selected.task),
    assignee: Object.freeze(selected.assignee) });
}
function parseReassign(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== reassignTaskDefinition.name) throw new ValidationError('Invalid task reassignment proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = taskReassignContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, ...selectionTarget(expected) });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Task or assignee eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The task or assignee changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    auditIds: Object.fromEntries(['proposed', 'approved', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { ...proposal.after, updated_at: '9999-12-31T23:59:59.999999999+00:00' },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('This task has too much text for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = taskReassignContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !taskReassignArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected task and new assignee and empty arguments are required');
  }
  assertSelection(context, selected.data);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 3, summary: TASK_REASSIGN_SUMMARY,
    parameters: taskReassignParametersFromSelection(selected.data), before: selected.data,
    after: taskReassignAfter(selected.data), expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseReassign(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseReassign(proposal);
  assertSelection(context, parsed.before);
  const tasks = require('../../services/task.service');
  const result = taskReassignResultSchema.safeParse(await tasks.reassignReviewedTask({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, taskId: parsed.parameters.task_id,
    expected: parsed.before, proposalId: parsed.id, actorDisplayName: context.member.displayName,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !taskReassignResultMatches(parsed, result.data)) {
    throw new AppError('The task reassignment result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'task', targetId: proposal.parameters.task_id });
const getStatusTarget = (proposal) => ({ task_id: proposal.parameters.task_id });

module.exports = { definitions, reassignTaskDefinition, getDefinition, selectTaskReassignment,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
