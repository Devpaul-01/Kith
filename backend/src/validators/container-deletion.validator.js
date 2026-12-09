const { z } = require('zod');
const { ValidationError } = require('../utils/errors');

// delete_container soft-deletes ONE container (sets deleted_at), exactly like the ordinary admin route:
//  - it is refused when any ledger entry is confirmed or resolved (money has moved), and that restriction
//    is re-checked at execution;
//  - tasks, ledger entries, participants, proofs and audit history are never touched or deleted, so the
//    historical data is preserved and an admin can restore the container;
//  - the card shows server-counted figures and states the effect; no notification is sent.
// The containers table has a BEFORE UPDATE trigger that sets updated_at from the database clock, so
// updated_at is never compared with the application clock; deleted_at is ours and must match it.
const CONTAINER_DELETION_SUMMARY = 'Delete the selected container.';
const uuid = z.string().uuid();
const timestamp = z.string().max(35).datetime({ offset: true });
const lowered = uuid.transform((id) => id.toLowerCase());
const count = z.number().int().min(0).max(1000000);
const containerStatus = z.enum(['active', 'completed', 'archived', 'cancelled']);
const containerType = z.enum(['event', 'recurring']);

// The container is the explicit client selection; the model supplies nothing.
const containerDeletionTargetSchema = z.object({ container_id: lowered }).strict();
const containerDeletionArgumentsSchema = z.object({}).strict();
const containerDeletionCallerSchema = z.object({ workspaceId: uuid, containerId: uuid, callerId: uuid, userId: uuid }).strict();

const containerDeletionContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  container: z.object({
    container_id: uuid, name: z.string().min(1).max(200), container_type: containerType, status: containerStatus,
    enable_money: z.boolean(), enable_tasks: z.boolean(), updated_at: timestamp,
  }).strict(),
  // Counted by the server at review time. paid_entry_count is always 0: confirmed or resolved entries make
  // the container ineligible.
  effects: z.object({
    participant_count: count, task_count: count, ledger_entry_count: count, unsettled_entry_count: count, paid_entry_count: z.literal(0),
  }).strict(),
}).strict();
// Raw read row; the service enforces that it is not already deleted.
const containerDeletionReadRowSchema = z.object({
  id: uuid, workspace_id: uuid, name: z.string().min(1).max(200), container_type: containerType, status: containerStatus,
  enable_money: z.boolean(), enable_tasks: z.boolean(), updated_at: timestamp, deleted_at: z.null(),
}).strip();

const containerDeletionParametersSchema = z.object({ container_id: uuid }).strict();

const afterContainerSchema = z.object({
  container_id: uuid, name: z.string().min(1).max(200), container_type: containerType, status: containerStatus,
  deleted_at: z.literal('on_approval'), updated_at: z.literal('on_approval'),
}).strict();
const afterEffectsSchema = z.object({
  deletion: z.literal('soft_delete'),
  visibility: z.literal('hidden_from_normal_views'),
  restore: z.literal('existing_admin_restore'),
  paid_entry_count: z.literal(0),
  preserved: z.object({
    participant_count: count, task_count: count, ledger_entry_count: count, unsettled_entry_count: count,
    participants: z.literal('preserved'), tasks: z.literal('preserved'), ledger_entries: z.literal('preserved'),
    proofs: z.literal('preserved'), audit_history: z.literal('preserved'),
  }).strict(),
  notification: z.literal('none'),
}).strict();
const containerDeletionAfterSchema = z.object({ container: afterContainerSchema, effects: afterEffectsSchema }).strict();

const containerDeletionResultSchema = z.object({
  container_id: uuid, status: containerStatus, deleted_at: timestamp, updated_at: timestamp,
}).strict();
const reviewedContainerDeletionSchema = z.object({
  userId: uuid, proposalId: uuid, expected: containerDeletionContextSchema, parameters: containerDeletionParametersSchema,
}).strict();

function containerDeletionParametersFromArgs(contextInput, argsInput) {
  const context = containerDeletionContextSchema.parse(contextInput);
  containerDeletionArgumentsSchema.parse(argsInput);
  return containerDeletionParametersSchema.parse({ container_id: context.container.container_id });
}

/** The exact card: the soft delete and everything it deliberately preserves. */
function containerDeletionAfter(contextInput, parametersInput) {
  const context = containerDeletionContextSchema.parse(contextInput);
  const parameters = containerDeletionParametersSchema.parse(parametersInput);
  if (parameters.container_id !== context.container.container_id) {
    throw new ValidationError('The parameters do not match the selected container');
  }
  const { container, effects } = context;
  return containerDeletionAfterSchema.parse({
    container: { container_id: container.container_id, name: container.name, container_type: container.container_type,
      status: container.status, deleted_at: 'on_approval', updated_at: 'on_approval' },
    effects: {
      deletion: 'soft_delete', visibility: 'hidden_from_normal_views', restore: 'existing_admin_restore', paid_entry_count: 0,
      preserved: { participant_count: effects.participant_count, task_count: effects.task_count,
        ledger_entry_count: effects.ledger_entry_count, unsettled_entry_count: effects.unsettled_entry_count,
        participants: 'preserved', tasks: 'preserved', ledger_entries: 'preserved', proofs: 'preserved', audit_history: 'preserved' },
      notification: 'none',
    },
  });
}

/** A result is certified only when it describes the reviewed container, with its status unchanged. */
function containerDeletionResultMatches(proposal, resultInput) {
  const result = containerDeletionResultSchema.safeParse(resultInput);
  if (!result.success) return false;
  const { after, parameters } = proposal;
  return result.data.container_id === after.container.container_id && result.data.container_id === parameters.container_id
    && result.data.status === after.container.status;
}

module.exports = {
  CONTAINER_DELETION_SUMMARY, containerDeletionTargetSchema, containerDeletionArgumentsSchema, containerDeletionCallerSchema,
  containerDeletionContextSchema, containerDeletionReadRowSchema, containerDeletionParametersSchema, containerDeletionAfterSchema,
  containerDeletionResultSchema, reviewedContainerDeletionSchema, containerDeletionParametersFromArgs, containerDeletionAfter,
  containerDeletionResultMatches,
};
