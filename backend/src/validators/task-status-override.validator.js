const { z } = require('zod');
const { BusinessRuleError, ValidationError } = require('../utils/errors');

// override_task_status is an admin hard override of ONE task's status. Unlike the ordinary
// route (which stamps completion fields only when completing and never clears them), the
// reviewed transition states every completion/confirmation field it will leave behind:
//  - entering `completed`: completed_at = the execution time, completed_by = the acting admin;
//  - leaving `completed` (or any stale completion data): completed_at/completed_by are cleared;
//  - admin confirmation (admin_confirmed_at/by, admin_note) is ALWAYS cleared: an override is never a
//    confirmation, and a confirmation of a completion that no longer stands must not survive;
//  - proofs are never touched, verified or implied verified: only their count is shown.
// `overdue` can be left but is not a requestable target (it is a time-derived state).
const TASK_STATUS_OVERRIDE_SUMMARY = 'Set the selected task to the requested status.';
const OVERRIDE_STATUSES = Object.freeze(['pending', 'in_progress', 'completed', 'cancelled']);
const SOURCE_STATUSES = Object.freeze(['pending', 'in_progress', 'completed', 'overdue', 'cancelled']);
const uuid = z.string().uuid();
const timestamp = z.string().max(35).datetime({ offset: true });
const lowered = uuid.transform((id) => id.toLowerCase());
const unsupportedText = /[\u0000\uD800-\uDFFF]/u;
const text = (max) => z.string().max(max).refine((value) => !unsupportedText.test(value), 'Text contains unsupported characters');
const note = z.string().trim().min(1).max(500).refine((value) => !unsupportedText.test(value), 'Text contains unsupported characters');

// The task is the explicit client selection; the model never supplies it.
const taskStatusOverrideSelectionSchema = z.object({ container_id: lowered, task_id: lowered }).strict();
// Model input: the status and, optionally, the completion note (omitted keeps it, null clears it).
const taskStatusOverrideArgumentsSchema = z.object({
  status: z.enum(OVERRIDE_STATUSES), note: note.nullable().optional(),
}).strict();
const taskStatusOverrideCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, taskId: uuid, callerId: uuid, userId: uuid,
}).strict();

const overrideTaskSnapshotSchema = z.object({
  task_id: uuid, title: z.string().min(1).max(200), assigned_to: uuid.nullable(), status: z.enum(SOURCE_STATUSES),
  completed_at: timestamp.nullable(), completed_by: uuid.nullable(), completion_note: text(2000).nullable(),
  admin_confirmed_at: timestamp.nullable(), admin_confirmed_by: uuid.nullable(), admin_note: text(2000).nullable(),
  proof_count: z.number().int().min(0).max(1000), updated_at: timestamp,
}).strict();
const taskStatusOverrideContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  container: z.object({ container_id: uuid, name: z.string().min(1).max(200), status: z.literal('active'),
    enable_tasks: z.literal(true), updated_at: timestamp }).strict(),
  task: overrideTaskSnapshotSchema,
}).strict();
// Raw read row; the proofs array is reduced to its length so no file metadata enters the card.
const taskStatusOverrideReadRowSchema = z.object({
  id: uuid, container_id: uuid, title: z.string().min(1).max(200), assigned_to: uuid.nullable(), status: z.enum(SOURCE_STATUSES),
  completed_at: timestamp.nullable(), completed_by: uuid.nullable(), completion_note: text(2000).nullable(),
  admin_confirmed_at: timestamp.nullable(), admin_confirmed_by: uuid.nullable(), admin_note: text(2000).nullable(),
  proofs: z.array(z.unknown()).max(1000), deleted_at: z.null(), updated_at: timestamp,
}).strip();

// parameters carry the RESOLVED completion note so the card shows exactly what will be stored. A kept stored
// note may be longer than a newly requested one (up to the stored 2000), so only the request is limited to 500.
const taskStatusOverrideParametersSchema = z.object({
  container_id: uuid, task_id: uuid, status: z.enum(OVERRIDE_STATUSES), completion_note: text(2000).nullable(),
}).strict();

const stateFields = {
  task_id: uuid, container_id: uuid, title: z.string().min(1).max(200), assigned_to: uuid.nullable(),
  status: z.enum(OVERRIDE_STATUSES), completed_by: uuid.nullable(), completion_note: text(2000).nullable(),
  admin_confirmed_at: z.null(), admin_confirmed_by: z.null(), admin_note: z.null(),
};
const consistentCompletion = (value) => (value.status === 'completed')
  === (value.completed_at !== null && value.completed_by !== null)
  && (value.status === 'completed' || (value.completed_at === null && value.completed_by === null));
const afterTaskSchema = z.object({
  ...stateFields, completed_at: z.literal('on_approval').nullable(), updated_at: z.literal('on_approval'),
}).strict().refine(consistentCompletion, 'Completion fields must match the status');
const resultTaskSchema = z.object({
  ...stateFields, completed_at: timestamp.nullable(), updated_at: timestamp,
}).strict().refine(consistentCompletion, 'Completion fields must match the status');
// containers/tasks have a BEFORE UPDATE trigger that sets updated_at = NOW() (database clock), so updated_at
// is never compared with the application clock; the service checks completed_at against its own clock instead.
const taskStatusOverrideAfterSchema = z.object({
  task: afterTaskSchema,
  effect: z.object({
    completion: z.enum(['set', 'cleared', 'unchanged']), admin_confirmation: z.enum(['cleared', 'unchanged']),
    proof_count: z.number().int().min(0).max(1000), proofs: z.literal('unchanged_unverified'),
  }).strict(),
}).strict();
const taskStatusOverrideResultSchema = z.object({ task: resultTaskSchema }).strict();

const reviewedTaskStatusOverrideSchema = z.object({
  userId: uuid, proposalId: uuid, expected: taskStatusOverrideContextSchema, parameters: taskStatusOverrideParametersSchema,
}).strict();

function assertOverrideAllowed(context, parameters) {
  if (parameters.container_id !== context.container.container_id || parameters.task_id !== context.task.task_id) {
    throw new ValidationError('The status override must use the selected task');
  }
  if (parameters.status === context.task.status) {
    throw new BusinessRuleError('The selected task already has that status');
  }
}

function taskStatusOverrideParametersFromArgs(selection, args) {
  const context = taskStatusOverrideContextSchema.parse(selection);
  const requested = taskStatusOverrideArgumentsSchema.parse(args);
  const parameters = taskStatusOverrideParametersSchema.parse({
    container_id: context.container.container_id, task_id: context.task.task_id, status: requested.status,
    completion_note: requested.note === undefined ? context.task.completion_note : requested.note,
  });
  assertOverrideAllowed(context, parameters);
  return parameters;
}

function taskStatusOverrideAfter(selection, parameters) {
  const context = taskStatusOverrideContextSchema.parse(selection);
  const requested = taskStatusOverrideParametersSchema.parse(parameters);
  assertOverrideAllowed(context, requested);
  const { task } = context;
  const completing = requested.status === 'completed';
  const hadCompletion = task.completed_at !== null || task.completed_by !== null;
  const hadConfirmation = task.admin_confirmed_at !== null || task.admin_confirmed_by !== null || task.admin_note !== null;
  return taskStatusOverrideAfterSchema.parse({
    task: {
      task_id: task.task_id, container_id: context.container.container_id, title: task.title, assigned_to: task.assigned_to,
      status: requested.status, completed_at: completing ? 'on_approval' : null, completed_by: completing ? context.actor_member_id : null,
      completion_note: requested.completion_note, admin_confirmed_at: null, admin_confirmed_by: null, admin_note: null,
      updated_at: 'on_approval',
    },
    effect: { completion: completing ? 'set' : hadCompletion ? 'cleared' : 'unchanged',
      admin_confirmation: hadConfirmation ? 'cleared' : 'unchanged', proof_count: task.proof_count, proofs: 'unchanged_unverified' },
  });
}

function taskStatusOverrideResultMatches(proposal, result) {
  const parsed = taskStatusOverrideResultSchema.safeParse(result);
  if (!parsed.success) return false;
  const planned = afterTaskSchema.safeParse({ ...parsed.data.task,
    completed_at: parsed.data.task.completed_at === null ? null : 'on_approval', updated_at: 'on_approval' });
  return planned.success && JSON.stringify(planned.data) === JSON.stringify(proposal.after.task);
}

/** Maps a stored row to the receipt shape (task_id from the row id). */
function taskStatusOverrideState(row) {
  return Object.fromEntries([...Object.keys(stateFields), 'completed_at', 'updated_at']
    .map((field) => [field, field === 'task_id' ? row?.id : row?.[field]]));
}

module.exports = {
  TASK_STATUS_OVERRIDE_SUMMARY, OVERRIDE_STATUSES, taskStatusOverrideSelectionSchema, taskStatusOverrideArgumentsSchema,
  taskStatusOverrideCallerSchema, taskStatusOverrideContextSchema, taskStatusOverrideReadRowSchema,
  taskStatusOverrideParametersSchema, taskStatusOverrideAfterSchema, taskStatusOverrideResultSchema,
  reviewedTaskStatusOverrideSchema, resultTaskSchema, taskStatusOverrideParametersFromArgs, taskStatusOverrideAfter,
  taskStatusOverrideResultMatches, taskStatusOverrideState,
};
