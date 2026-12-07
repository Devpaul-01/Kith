const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, taskStatusOverrideSelectionSchema, taskStatusOverrideContextSchema, taskStatusOverrideArgumentsSchema,
  taskStatusOverrideResultSchema, taskStatusOverrideParametersFromArgs, taskStatusOverrideAfter, taskStatusOverrideResultMatches,
  TASK_STATUS_OVERRIDE_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const overrideTaskStatusDefinition = Object.freeze({
  name: 'override_task_status', tier: 4, minRole: 'admin',
  description: 'Propose an admin override of the status of the one task explicitly selected for this message, in an active task-enabled container. Admin only. Supply the requested status (pending, in_progress, completed or cancelled; overdue cannot be requested) and, only if asked, a note (1-500 characters; omit it to keep the stored completion note, null to clear it). The new status must differ from the current one. Never supply a task, container, assignee or timestamp. The card shows the exact transition: entering completed records the approval time as the completion time and the acting admin as the completer; leaving completed (or any stale completion data) clears the completion time and completer; any admin confirmation (confirmed time, confirmer, confirmation note) is always cleared, because an override is never a confirmation. Proof attachments are never changed, opened or treated as verified: the card shows only how many exist. It is not the task owner updating their own progress (update_task) and not admin confirmation (admin_confirm_task), reassignment, rescheduling or deletion. Approval alone never applies it: the user must then use the separate typed confirm control. Chat text, history, search candidates, IDs in prose and other selections cannot choose the task, approve or confirm.',
  parameterSchema: taskStatusOverrideArgumentsSchema,
});
const definitions = Object.freeze([overrideTaskStatusDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can override this task status');
  }
}
async function readSelection({ context, containerId, taskId }) {
  assertAgentContext(context, 'admin');
  const target = taskStatusOverrideSelectionSchema.safeParse({ container_id: containerId, task_id: taskId });
  if (!target.success) throw new ValidationError('Invalid task selection');
  const tasks = require('../../services/task.service');
  const selected = taskStatusOverrideContextSchema.safeParse(await tasks.getTaskStatusOverrideContext({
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
async function selectTaskStatusOverride({ context, containerId, taskId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId, taskId });
  return Object.freeze({ ...selected, container: Object.freeze(selected.container), task: Object.freeze(selected.task) });
}
function parseOverride(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== overrideTaskStatusDefinition.name) throw new ValidationError('Invalid task status override proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = taskStatusOverrideContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container.container_id, taskId: expected.task.task_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Task eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The task or its container changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999+00:00';
  const { task } = proposal.after;
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: '9999-12-31T23:59:59.999999999Z' },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { task: { ...task, completed_at: task.completed_at === null ? null : maxTimestamp, updated_at: maxTimestamp } },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('This override is too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = taskStatusOverrideContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !taskStatusOverrideArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected task and a valid status are required');
  }
  assertSelection(context, selected.data);
  const parameters = taskStatusOverrideParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: TASK_STATUS_OVERRIDE_SUMMARY, parameters,
    before: selected.data, after: taskStatusOverrideAfter(selected.data, parameters),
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
  const tasks = require('../../services/task.service');
  const result = taskStatusOverrideResultSchema.safeParse(await tasks.overrideReviewedTaskStatus({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, taskId: parsed.parameters.task_id,
    expected: parsed.before, parameters: parsed.parameters, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !taskStatusOverrideResultMatches(parsed, result.data)) {
    throw new AppError('The task status result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'task', targetId: proposal.parameters.task_id });
const getStatusTarget = (proposal) => ({ container_id: proposal.parameters.container_id, task_id: proposal.parameters.task_id });

module.exports = { definitions, overrideTaskStatusDefinition, getDefinition, selectTaskStatusOverride,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
