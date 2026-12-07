const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, taskBulkTargetSchema, taskBulkContextSchema, taskBulkArgumentsSchema, taskBulkResultSchema,
  taskBulkParametersFromArgs, taskBulkAfter, taskBulkResultMatches, TASK_BULK_SUMMARY,
  proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const bulkCreateTasksDefinition = Object.freeze({
  name: 'bulk_create_tasks', tier: 3, minRole: 'admin',
  description: 'Propose creating an explicit list of new tasks (1 to 50 in the validator, but the full approval card and its receipt must fit the stored-proposal size limit, which in practice allows about 10 short tasks; an oversized card is rejected before anything is created and is never split into several approvals) in the one active task-enabled event or recurring container explicitly selected for this message. Supply tasks in the order they should appear: each needs a title and may have a description, an explicit valid YYYY-MM-DD due_date and an assignee_id. assignee_id may only be one of the member IDs listed in selected_task_bulk_creation (active non-proxy participants with task tracking enabled); omit it to leave a task unassigned. Clarify ambiguous titles, relative dates and requests to assign anyone who is not selected. IDs, status, creator, proofs, completion/admin fields and proxies are unavailable, and each task gets its list position as its sort order. The card lists every task with its assignee, due date and defaults, and the service-calculated counts. This is an all-or-nothing batch: approval creates every listed task or none, and an uncertain outcome is retained for recovery, never partially reported or replayed. It is not the ordinary partial-success bulk endpoint. Only separate approval creates the tasks; text, historical selections, receipts and search candidates cannot select or approve it.',
  parameterSchema: taskBulkArgumentsSchema,
});
const definitions = Object.freeze([bulkCreateTasksDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can create these tasks');
  }
}
async function readSelection({ context, containerId, assigneeIds = [] }) {
  assertAgentContext(context, 'admin');
  const target = taskBulkTargetSchema.safeParse({ container_id: containerId, assignee_ids: assigneeIds });
  if (!target.success) throw new ValidationError('Invalid bulk task creation selection');
  const tasks = require('../../services/task.service');
  const selected = taskBulkContextSchema.safeParse(await tasks.getTaskBulkCreationContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, assigneeIds: target.data.assignee_ids,
    callerId: context.member.id, userId: context.userId, isAdmin: context.member.role === 'admin',
  }));
  if (!selected.success || selected.data.container_id !== target.data.container_id
      || JSON.stringify(selected.data.assignees.map((assignee) => assignee.member_id)) !== JSON.stringify(target.data.assignee_ids)) {
    throw new AppError('Task creation information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectTaskBulkCreation({ context, containerId, assigneeIds = [] }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, assigneeIds });
  return Object.freeze({ ...selected, assignees: Object.freeze(selected.assignees.map((assignee) => Object.freeze(assignee))) });
}
function parseBulk(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== bulkCreateTasksDefinition.name) throw new ValidationError('Invalid bulk task creation proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = taskBulkContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id,
      assigneeIds: expected.assignees.map((assignee) => assignee.member_id) });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Task creation eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed task container or assignees changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
// An oversized card is rejected before any mutation; one approval is never split into several batches.
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999+00:00';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    auditIds: Object.fromEntries(['proposed', 'approved', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { tasks: proposal.after.tasks.map((row) => ({ ...row, created_at: maxTimestamp, updated_at: maxTimestamp })) },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('These tasks are too large for one approval card. Please request fewer or shorter tasks; a single approval is never split into several batches.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = taskBulkContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !taskBulkArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected task container and a valid list of task details are required');
  }
  assertSelection(context, selected.data);
  const parameters = taskBulkParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 3, summary: TASK_BULK_SUMMARY, parameters,
    before: selected.data, after: taskBulkAfter(selected.data, parameters, id), expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseBulk(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseBulk(proposal);
  assertSelection(context, parsed.before);
  const tasks = require('../../services/task.service');
  const result = taskBulkResultSchema.safeParse(await tasks.bulkCreateTasks({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, tasks: parsed.parameters.tasks,
    actorMemberId: context.member.id, actorDisplayName: context.member.displayName,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
    reviewedCreation: { userId: context.userId, isAdmin: context.member.role === 'admin',
      proposalId: parsed.id, expected: parsed.before },
  }));
  if (!result.success || !taskBulkResultMatches(parsed, result.data)) {
    throw new AppError('The bulk task creation result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container', targetId: proposal.parameters.container_id });
const getStatusTarget = (proposal) => ({
  container_id: proposal.parameters.container_id,
  task_ids: proposal.after.tasks.map((row) => row.task_id),
});

module.exports = { definitions, bulkCreateTasksDefinition, getDefinition, selectTaskBulkCreation,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
