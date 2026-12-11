const { z } = require('zod');
const { ValidationError } = require('../utils/errors');

// delete_task removes ONE task from ONE container exactly like the ordinary admin route's soft delete:
//  - only deleted_at is set; the row, its stored proof/attachment metadata and the files in storage stay as they
//    are (nothing is hard-deleted and no file is removed), the task is simply hidden from normal views;
//  - the task's status, completion and confirmation are not changed and nobody is notified;
//  - nothing else references a task, so ledger entries, targets and audit history are untouched.
// container_tasks has a BEFORE UPDATE trigger that sets updated_at from the database clock, so updated_at is only
// required to move forward; deleted_at is ours and must match the execution time exactly.
const TASK_DELETION_SUMMARY = 'Delete the selected task.';
const uuid = z.string().uuid();
const timestamp = z.string().max(35).datetime({ offset: true });
const lowered = uuid.transform((id) => id.toLowerCase());
const count = z.number().int().min(0).max(1000000);
const containerStatus = z.enum(['active', 'completed', 'archived', 'cancelled']);
const taskStatus = z.enum(['pending', 'in_progress', 'completed', 'overdue', 'cancelled']);
const dueDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const title = z.string().min(1).max(200);

// The task is the explicit client selection; the model supplies nothing.
const taskDeletionTargetSchema = z.object({ container_id: lowered, task_id: lowered }).strict();
const taskDeletionArgumentsSchema = z.object({}).strict();
const taskDeletionCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, taskId: uuid, callerId: uuid, userId: uuid,
}).strict();

const taskDeletionContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  container: z.object({ container_id: uuid, name: z.string().min(1).max(500), status: containerStatus }).strict(),
  task: z.object({
    task_id: uuid, title, assigned_to: uuid.nullable(), status: taskStatus, due_date: dueDate,
    completed_at: timestamp.nullable(), admin_confirmed_at: timestamp.nullable(), updated_at: timestamp,
  }).strict(),
  // Counted by the server from the stored proofs array; file names and paths never enter the card.
  effects: z.object({ attachment_count: count }).strict(),
}).strict();
// Raw read row: the proofs array is reduced to its length so no file metadata enters the card.
const taskDeletionReadRowSchema = z.object({
  id: uuid, container_id: uuid, title, assigned_to: uuid.nullable(), status: taskStatus, due_date: dueDate,
  completed_at: timestamp.nullable(), admin_confirmed_at: timestamp.nullable(), proofs: z.array(z.unknown()).max(1000),
  deleted_at: z.null(), updated_at: timestamp,
}).strip();
// What the conditional update returns.
const taskDeletionUpdatedRowSchema = z.object({
  id: uuid, container_id: uuid, deleted_at: timestamp, updated_at: timestamp,
}).strip();

const taskDeletionParametersSchema = z.object({ container_id: uuid, task_id: uuid }).strict();

const afterTaskSchema = z.object({
  task_id: uuid, container_id: uuid, container_name: z.string().min(1).max(500), title, status: taskStatus,
  task_record: z.literal('deleted'), deleted_at: z.literal('on_approval'), updated_at: z.literal('on_approval'),
}).strict();
const afterEffectsSchema = z.object({
  deletion: z.literal('soft_delete'), hard_delete: z.literal('not_performed'), visibility: z.literal('hidden_from_task_views'),
  attachments: z.object({ attachment_count: count, files: z.literal('retained_in_storage') }).strict(),
  status_and_completion: z.literal('unchanged'), notification: z.literal('none'), ledger_entries: z.literal('unchanged'),
  audit_history: z.literal('preserved'),
}).strict();
const taskDeletionAfterSchema = z.object({ task: afterTaskSchema, effects: afterEffectsSchema }).strict();

const taskDeletionResultSchema = z.object({
  task_id: uuid, container_id: uuid, deleted_at: timestamp, updated_at: timestamp,
}).strict();
const reviewedTaskDeletionSchema = z.object({
  userId: uuid, proposalId: uuid, expected: taskDeletionContextSchema, parameters: taskDeletionParametersSchema,
}).strict();

function taskDeletionParametersFromArgs(contextInput, argsInput) {
  const context = taskDeletionContextSchema.parse(contextInput);
  taskDeletionArgumentsSchema.parse(argsInput);
  return taskDeletionParametersSchema.parse({ container_id: context.container.container_id, task_id: context.task.task_id });
}

/** The exact card: the soft delete and everything deliberately left as it is. */
function taskDeletionAfter(contextInput, parametersInput) {
  const context = taskDeletionContextSchema.parse(contextInput);
  const parameters = taskDeletionParametersSchema.parse(parametersInput);
  if (parameters.task_id !== context.task.task_id || parameters.container_id !== context.container.container_id) {
    throw new ValidationError('The parameters do not match the selected task');
  }
  const { container, task, effects } = context;
  return taskDeletionAfterSchema.parse({
    task: { task_id: task.task_id, container_id: container.container_id, container_name: container.name, title: task.title,
      status: task.status, task_record: 'deleted', deleted_at: 'on_approval', updated_at: 'on_approval' },
    effects: {
      deletion: 'soft_delete', hard_delete: 'not_performed', visibility: 'hidden_from_task_views',
      attachments: { attachment_count: effects.attachment_count, files: 'retained_in_storage' },
      status_and_completion: 'unchanged', notification: 'none', ledger_entries: 'unchanged', audit_history: 'preserved',
    },
  });
}

/** A result is certified only when it names the reviewed task and container. */
function taskDeletionResultMatches(proposal, resultInput) {
  const result = taskDeletionResultSchema.safeParse(resultInput);
  if (!result.success) return false;
  return result.data.task_id === proposal.after.task.task_id && result.data.task_id === proposal.parameters.task_id
    && result.data.container_id === proposal.after.task.container_id && result.data.container_id === proposal.parameters.container_id;
}

module.exports = {
  TASK_DELETION_SUMMARY, taskDeletionTargetSchema, taskDeletionArgumentsSchema, taskDeletionCallerSchema,
  taskDeletionContextSchema, taskDeletionReadRowSchema, taskDeletionUpdatedRowSchema, taskDeletionParametersSchema,
  taskDeletionAfterSchema, taskDeletionResultSchema, reviewedTaskDeletionSchema, taskDeletionParametersFromArgs,
  taskDeletionAfter, taskDeletionResultMatches,
};
