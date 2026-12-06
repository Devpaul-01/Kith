const crypto = require('crypto');
const { z } = require('zod');
const { ValidationError } = require('../utils/errors');
const {
  taskCreationDataSchema, taskCreationAssigneeSchema, taskCreationContextSchema, taskCreationStateSchema,
} = require('./task-creation.validator');

// Opt-in atomic reviewed task batch. The ordinary bulk endpoint keeps its per-row partial success;
// this effect is all-or-nothing: one multi-row INSERT with IDs fixed by the proposal.
const TASK_BULK_MAX = 50;
const TASK_BULK_ASSIGNEES_MAX = 10;
const TASK_BULK_SUMMARY = 'Create the listed tasks in the selected container as one all-or-nothing batch.';
const timestamp = z.string().max(35).datetime({ offset: true });
const uuid = z.string().uuid();
const lowerUuid = uuid.transform((id) => id.toLowerCase());
const distinct = (values) => new Set(values).size === values.length;

// Explicit client selection: the container and at most ten distinct members tasks may be assigned to.
const taskBulkTargetSchema = z.object({
  container_id: lowerUuid,
  assignee_ids: z.array(lowerUuid).max(TASK_BULK_ASSIGNEES_MAX).refine(distinct, 'Assignees must be distinct').default([]),
}).strict();

// Model input: one entry per task, in the order they should appear. Assignees are member IDs from the selection.
const taskBulkEntryArgumentsSchema = taskCreationDataSchema.omit({ assigned_to: true })
  .extend({ assignee_id: lowerUuid.nullable().default(null) }).strict();
const taskBulkArgumentsSchema = z.object({
  tasks: z.array(taskBulkEntryArgumentsSchema).min(1).max(TASK_BULK_MAX),
}).strict();

const taskBulkParametersSchema = z.object({
  container_id: uuid,
  tasks: z.array(taskCreationDataSchema).min(1).max(TASK_BULK_MAX),
}).strict();

const taskBulkContextSchema = taskCreationContextSchema.omit({ assignee: true, task: true }).extend({
  assignees: z.array(taskCreationAssigneeSchema).max(TASK_BULK_ASSIGNEES_MAX),
}).strict().refine((value) => distinct(value.assignees.map((assignee) => assignee.member_id)), 'Assignees must be distinct');

// Planned row state: new-task defaults plus the reviewed list position as sort_order.
const taskBulkStateSchema = taskCreationStateSchema.extend({ sort_order: z.number().int().min(0).max(TASK_BULK_MAX - 1) });
const taskBulkRowSchema = taskBulkStateSchema.extend({ created_at: timestamp, updated_at: timestamp });
const taskBulkAfterRowSchema = taskBulkStateSchema.extend({
  created_at: z.literal('on_approval'), updated_at: z.literal('on_approval'),
});
const taskBulkAfterSchema = z.object({
  tasks: z.array(taskBulkAfterRowSchema).min(1).max(TASK_BULK_MAX),
}).strict();
const taskBulkResultSchema = z.object({
  tasks: z.array(taskBulkRowSchema.refine((row) => Date.parse(row.created_at) === Date.parse(row.updated_at),
    'Task timestamps must match')).min(1).max(TASK_BULK_MAX),
}).strict().refine((value) => new Set(value.tasks.map((row) => Date.parse(row.created_at))).size === 1,
  'Rows must share one timestamp');

const taskBulkCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, assigneeIds: z.array(uuid).max(TASK_BULK_ASSIGNEES_MAX).refine(distinct),
  callerId: uuid, userId: uuid, isAdmin: z.boolean(),
}).strict();
const reviewedTaskBulkCreationSchema = z.object({
  userId: uuid, isAdmin: z.boolean(), proposalId: uuid, expected: taskBulkContextSchema,
}).strict();

/** Deterministic task IDs: the proposal fixes every new row's UUID, in list order, before approval. */
function taskBulkId(proposalId, index) {
  const bytes = crypto.createHash('sha256').update(`kith-task-bulk:${proposalId}:${index}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function assertAssignedToSelected(selected, rows) {
  const allowed = new Set(selected.assignees.map((assignee) => assignee.member_id));
  if (rows.some((row) => row.assigned_to !== null && !allowed.has(row.assigned_to))) {
    throw new ValidationError('Tasks may only be assigned to the explicitly selected members');
  }
}

function taskBulkParametersFromArgs(selection, args) {
  const selected = taskBulkContextSchema.parse(selection);
  const { tasks } = taskBulkArgumentsSchema.parse(args);
  const rows = tasks.map(({ assignee_id: assignedTo, ...data }) => ({ ...data, assigned_to: assignedTo }));
  assertAssignedToSelected(selected, rows);
  return taskBulkParametersSchema.parse({ container_id: selected.container_id, tasks: rows });
}

function taskBulkRowState({ data, containerId, taskId, index, actorMemberId }) {
  return taskBulkStateSchema.parse({
    ...taskCreationDataSchema.parse(data), task_id: taskId, container_id: containerId,
    status: 'pending', completed_at: null, completed_by: null, completion_note: null,
    proofs: [], sort_order: index, created_by: actorMemberId, deleted_at: null,
    admin_confirmed_at: null, admin_confirmed_by: null, admin_note: null,
  });
}

function taskBulkAfter(selection, parameters, proposalId) {
  const selected = taskBulkContextSchema.parse(selection);
  const requested = taskBulkParametersSchema.parse(parameters);
  if (requested.container_id !== selected.container_id) throw new ValidationError('Tasks must use the selected container');
  assertAssignedToSelected(selected, requested.tasks);
  return taskBulkAfterSchema.parse({
    tasks: requested.tasks.map((data, index) => ({
      ...taskBulkRowState({ data, containerId: requested.container_id, taskId: taskBulkId(proposalId, index),
        index, actorMemberId: selected.actor_member_id }),
      created_at: 'on_approval', updated_at: 'on_approval',
    })),
  });
}

function taskBulkResultMatches(proposal, result) {
  const parsed = taskBulkResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(taskBulkAfterSchema.parse({
    tasks: parsed.data.tasks.map((row) => ({ ...row, created_at: 'on_approval', updated_at: 'on_approval' })),
  })) === JSON.stringify(proposal.after);
}

/** Maps a stored row to the receipt shape (task_id from the row id). */
function taskBulkState(row) {
  return Object.fromEntries(Object.keys(taskBulkRowSchema.shape)
    .map((field) => [field, field === 'task_id' ? row?.id : row?.[field]]));
}

module.exports = {
  TASK_BULK_MAX, TASK_BULK_ASSIGNEES_MAX, TASK_BULK_SUMMARY, taskBulkTargetSchema, taskBulkArgumentsSchema,
  taskBulkParametersSchema, taskBulkContextSchema, taskBulkStateSchema, taskBulkRowSchema, taskBulkAfterSchema,
  taskBulkResultSchema, taskBulkCallerSchema, reviewedTaskBulkCreationSchema, taskBulkId,
  taskBulkParametersFromArgs, taskBulkRowState, taskBulkAfter, taskBulkResultMatches, taskBulkState,
};
