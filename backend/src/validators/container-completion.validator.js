const crypto = require('crypto');
const { z } = require('zod');
const { ValidationError } = require('../utils/errors');

// complete_container completes ONE active container. It preserves the ordinary route's orchestration
// (status change, an auto-created "<name> completed" milestone, participant notifications) but:
//  - never accepts or writes outcome files (uploads are out of scope; outcome_files is left untouched);
//  - states every effect on the card, with server-counted figures, and never closes, cancels,
//    confirms or resolves the container's tasks, ledger entries or participants;
//  - treats the milestone and the notifications as best-effort follow-ups after the certified status
//    change, and reports the milestone honestly in the receipt (the receipt never claims delivery).
// The containers table has a BEFORE UPDATE trigger that sets updated_at from the database clock, so
// updated_at is never compared with the application clock; completed_at is ours and must match it.
const CONTAINER_COMPLETION_SUMMARY = 'Complete the selected container.';
const OUTCOME_DETAILS_MAX = 2000;
const uuid = z.string().uuid();
const timestamp = z.string().max(35).datetime({ offset: true });
const lowered = uuid.transform((id) => id.toLowerCase());
const unsupportedText = /[\u0000\uD800-\uDFFF]/u;
const text = (max) => z.string().max(max).refine((value) => !unsupportedText.test(value), 'Text contains unsupported characters');
const outcomeDetails = z.string().trim().min(1).max(OUTCOME_DETAILS_MAX)
  .refine((value) => !unsupportedText.test(value), 'Text contains unsupported characters');
const count = z.number().int().min(0).max(1000000);

// The container is the explicit client selection; the model never supplies it.
const containerCompletionTargetSchema = z.object({ container_id: lowered }).strict();
// Model input: only the optional outcome details (null/omitted means none). No files.
const containerCompletionArgumentsSchema = z.object({ outcome_details: outcomeDetails.nullable().optional() }).strict();
const containerCompletionCallerSchema = z.object({ workspaceId: uuid, containerId: uuid, callerId: uuid, userId: uuid }).strict();

const containerCompletionContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  container: z.object({
    container_id: uuid, name: z.string().min(1).max(200), container_type: z.enum(['event', 'recurring']), status: z.literal('active'),
    enable_money: z.boolean(), enable_tasks: z.boolean(), updated_at: timestamp,
  }).strict(),
  // Counted by the server at review time; completion leaves all of them exactly as they are.
  effects: z.object({ participant_count: count, open_task_count: count, unsettled_entry_count: count }).strict(),
}).strict();
// Raw read row. Eligibility (active, no existing completion data) is enforced by the service.
const containerCompletionReadRowSchema = z.object({
  id: uuid, workspace_id: uuid, name: z.string().min(1).max(200), container_type: z.enum(['event', 'recurring']),
  status: z.enum(['active', 'completed', 'archived', 'cancelled']), enable_money: z.boolean(), enable_tasks: z.boolean(),
  updated_at: timestamp, completed_at: timestamp.nullable(), outcome_details: text(5000).nullable(),
  outcome_files: z.array(z.unknown()).max(100), deleted_at: z.null(),
}).strip();

const containerCompletionParametersSchema = z.object({ container_id: uuid, outcome_details: outcomeDetails.nullable() }).strict();

/** Deterministic milestone ID: the proposal fixes it before approval so a receipt can locate the milestone. */
function containerCompletionMilestoneId(proposalId) {
  const bytes = crypto.createHash('sha256').update(`kith-container-completion-milestone:${proposalId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const afterContainerSchema = z.object({
  container_id: uuid, name: z.string().min(1).max(200), container_type: z.enum(['event', 'recurring']), status: z.literal('completed'),
  completed_at: z.literal('on_approval'), outcome_details: outcomeDetails.nullable(), outcome_files: z.literal('unchanged'),
  updated_at: z.literal('on_approval'),
}).strict();
const afterEffectsSchema = z.object({
  milestone: z.object({
    milestone_id: uuid, title: z.string().min(1).max(210), milestone_type: z.literal('custom'), milestone_date: z.literal('on_approval'),
    description_from_outcome_details: z.boolean(), created_by: uuid, mode: z.literal('best_effort_after_completion'),
  }).strict(),
  notification: z.object({ type: z.literal('container_completed'), recipient_count: count, mode: z.literal('best_effort_after_completion') }).strict(),
  left_unchanged: z.object({
    open_task_count: count, unsettled_entry_count: count, tasks: z.literal('unchanged'), ledger_entries: z.literal('unchanged'),
    participants: z.literal('unchanged'),
  }).strict(),
}).strict();
const containerCompletionAfterSchema = z.object({ container: afterContainerSchema, effects: afterEffectsSchema }).strict();

const containerCompletionResultSchema = z.object({
  container_id: uuid, status: z.literal('completed'), completed_at: timestamp, updated_at: timestamp,
  outcome_details: outcomeDetails.nullable(),
  // 'created' only when the insert returned the planned row; otherwise the milestone is not confirmed.
  milestone: z.object({ milestone_id: uuid, outcome: z.enum(['created', 'unconfirmed']) }).strict(),
}).strict();
const reviewedContainerCompletionSchema = z.object({
  userId: uuid, proposalId: uuid, expected: containerCompletionContextSchema, parameters: containerCompletionParametersSchema,
}).strict();

function parametersFromArgs(contextInput, argsInput) {
  const context = containerCompletionContextSchema.parse(contextInput);
  const args = containerCompletionArgumentsSchema.parse(argsInput);
  return containerCompletionParametersSchema.parse({ container_id: context.container.container_id,
    outcome_details: args.outcome_details ?? null });
}
const containerCompletionParametersFromArgs = parametersFromArgs;

/** The exact card: every field the completion sets and every effect it deliberately leaves alone. */
function containerCompletionAfter(contextInput, parametersInput, proposalId) {
  const context = containerCompletionContextSchema.parse(contextInput);
  const parameters = containerCompletionParametersSchema.parse(parametersInput);
  if (parameters.container_id !== context.container.container_id) {
    throw new ValidationError('The parameters do not match the selected container');
  }
  const { container, effects } = context;
  return containerCompletionAfterSchema.parse({
    container: { container_id: container.container_id, name: container.name, container_type: container.container_type, status: 'completed',
      completed_at: 'on_approval', outcome_details: parameters.outcome_details, outcome_files: 'unchanged', updated_at: 'on_approval' },
    effects: {
      milestone: { milestone_id: containerCompletionMilestoneId(uuid.parse(proposalId)), title: `${container.name} completed`,
        milestone_type: 'custom', milestone_date: 'on_approval', description_from_outcome_details: parameters.outcome_details !== null,
        created_by: context.actor_member_id, mode: 'best_effort_after_completion' },
      notification: { type: 'container_completed', recipient_count: effects.participant_count, mode: 'best_effort_after_completion' },
      left_unchanged: { open_task_count: effects.open_task_count, unsettled_entry_count: effects.unsettled_entry_count,
        tasks: 'unchanged', ledger_entries: 'unchanged', participants: 'unchanged' },
    },
  });
}

/** A result is certified only when it describes the reviewed container, details and milestone. */
function containerCompletionResultMatches(proposal, resultInput) {
  const result = containerCompletionResultSchema.safeParse(resultInput);
  if (!result.success) return false;
  const { after, parameters } = proposal;
  return result.data.container_id === after.container.container_id && result.data.container_id === parameters.container_id
    && result.data.outcome_details === after.container.outcome_details
    && result.data.milestone.milestone_id === after.effects.milestone.milestone_id;
}

module.exports = {
  CONTAINER_COMPLETION_SUMMARY, OUTCOME_DETAILS_MAX, containerCompletionTargetSchema, containerCompletionArgumentsSchema,
  containerCompletionCallerSchema, containerCompletionContextSchema, containerCompletionReadRowSchema,
  containerCompletionParametersSchema, containerCompletionAfterSchema, containerCompletionResultSchema,
  reviewedContainerCompletionSchema, containerCompletionParametersFromArgs, containerCompletionAfter,
  containerCompletionResultMatches, containerCompletionMilestoneId,
};
