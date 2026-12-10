const { z } = require('zod');
const { ValidationError } = require('../utils/errors');

// remove_participant removes ONE participant from ONE container, exactly like the ordinary admin route:
//  - the participant row is deleted (the member's workspace account is untouched);
//  - it is refused when the participant has any confirmed or resolved ledger entry in the container
//    (money has moved), and that restriction is re-checked at execution;
//  - ledger entries, tasks and audit history are never deleted, so they are preserved;
//  - the participant's target history and cycle carry-forward records reference the participant row with
//    ON DELETE CASCADE, so they are permanently deleted with it. The card therefore shows how many of each
//    will be lost instead of hiding it; nobody is notified.
const PARTICIPANT_REMOVAL_SUMMARY = 'Remove the selected participant.';
const uuid = z.string().uuid();
const timestamp = z.string().max(35).datetime({ offset: true });
const lowered = uuid.transform((id) => id.toLowerCase());
const count = z.number().int().min(0).max(1000000);
const containerStatus = z.enum(['active', 'completed', 'archived', 'cancelled']);
const containerType = z.enum(['event', 'recurring']);
const nullableText = (max) => z.string().max(max).nullable();

// The participant is the explicit client selection; the model supplies nothing.
const participantRemovalTargetSchema = z.object({ container_id: lowered, participant_id: lowered }).strict();
const participantRemovalArgumentsSchema = z.object({}).strict();
const participantRemovalCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, participantId: uuid, callerId: uuid, userId: uuid,
}).strict();

const participantRemovalContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  container: z.object({
    container_id: uuid, name: z.string().min(1).max(500), container_type: containerType, status: containerStatus,
    enable_money: z.boolean(), enable_tasks: z.boolean(), updated_at: timestamp,
  }).strict(),
  // Free-text notes are deliberately not part of the card.
  participant: z.object({
    participant_id: uuid, workspace_member_id: uuid, display_name: z.string().min(1).max(500),
    selected_member_role: z.enum(['admin', 'member']), selected_member_proxy: z.boolean(), member_active: z.boolean(),
    role: nullableText(2000), money_enabled: z.boolean(), tasks_enabled: z.boolean(), exclude_from_public: z.boolean(),
    added_at: timestamp,
  }).strict(),
  // Counted by the server at review time. paid_entry_count is always 0: confirmed or resolved entries make
  // the participant ineligible.
  effects: z.object({
    paid_entry_count: z.literal(0), unsettled_entry_count: count, open_task_count: count,
    target_count: count, carry_forward_count: count,
  }).strict(),
}).strict();
// Raw read row (the member join is validated by the service).
const participantRemovalReadRowSchema = z.object({
  id: uuid, container_id: uuid, workspace_member_id: uuid, role: nullableText(2000),
  money_enabled: z.boolean(), tasks_enabled: z.boolean(), exclude_from_public: z.boolean(), added_at: timestamp,
}).strip();
// What the conditional delete returns.
const participantRemovalDeletedRowSchema = z.object({
  id: uuid, container_id: uuid, workspace_member_id: uuid,
}).strip();

const participantRemovalParametersSchema = z.object({ container_id: uuid, participant_id: uuid }).strict();

const afterParticipantSchema = z.object({
  participant_id: uuid, workspace_member_id: uuid, display_name: z.string().min(1).max(500),
  container_id: uuid, container_name: z.string().min(1).max(500), participant_record: z.literal('removed'),
}).strict();
const afterEffectsSchema = z.object({
  member_account: z.literal('unchanged'),
  paid_entry_count: z.literal(0),
  // Irreversible: these records are deleted together with the participant row.
  deleted_with_participant: z.object({ target_count: count, carry_forward_count: count, irreversible: z.literal(true) }).strict(),
  preserved: z.object({
    unsettled_entry_count: count, open_task_count: count,
    ledger_entries: z.literal('preserved'), tasks: z.literal('preserved'), audit_history: z.literal('preserved'),
  }).strict(),
  notification: z.literal('none'),
}).strict();
const participantRemovalAfterSchema = z.object({ participant: afterParticipantSchema, effects: afterEffectsSchema }).strict();

const participantRemovalResultSchema = z.object({ container_id: uuid, participant_id: uuid, workspace_member_id: uuid }).strict();
const reviewedParticipantRemovalSchema = z.object({
  userId: uuid, proposalId: uuid, expected: participantRemovalContextSchema, parameters: participantRemovalParametersSchema,
}).strict();

function participantRemovalParametersFromArgs(contextInput, argsInput) {
  const context = participantRemovalContextSchema.parse(contextInput);
  participantRemovalArgumentsSchema.parse(argsInput);
  return participantRemovalParametersSchema.parse({
    container_id: context.container.container_id, participant_id: context.participant.participant_id,
  });
}

/** The exact card: the removal, the history deleted with it and everything deliberately preserved. */
function participantRemovalAfter(contextInput, parametersInput) {
  const context = participantRemovalContextSchema.parse(contextInput);
  const parameters = participantRemovalParametersSchema.parse(parametersInput);
  if (parameters.container_id !== context.container.container_id || parameters.participant_id !== context.participant.participant_id) {
    throw new ValidationError('The parameters do not match the selected participant');
  }
  const { container, participant, effects } = context;
  return participantRemovalAfterSchema.parse({
    participant: { participant_id: participant.participant_id, workspace_member_id: participant.workspace_member_id,
      display_name: participant.display_name, container_id: container.container_id, container_name: container.name,
      participant_record: 'removed' },
    effects: {
      member_account: 'unchanged', paid_entry_count: 0,
      deleted_with_participant: { target_count: effects.target_count, carry_forward_count: effects.carry_forward_count, irreversible: true },
      preserved: { unsettled_entry_count: effects.unsettled_entry_count, open_task_count: effects.open_task_count,
        ledger_entries: 'preserved', tasks: 'preserved', audit_history: 'preserved' },
      notification: 'none',
    },
  });
}

/** A result is certified only when it names the reviewed participant, container and member. */
function participantRemovalResultMatches(proposal, resultInput) {
  const result = participantRemovalResultSchema.safeParse(resultInput);
  if (!result.success) return false;
  const { after, parameters } = proposal;
  return result.data.container_id === parameters.container_id && result.data.container_id === after.participant.container_id
    && result.data.participant_id === parameters.participant_id && result.data.participant_id === after.participant.participant_id
    && result.data.workspace_member_id === after.participant.workspace_member_id;
}

module.exports = {
  PARTICIPANT_REMOVAL_SUMMARY, participantRemovalTargetSchema, participantRemovalArgumentsSchema, participantRemovalCallerSchema,
  participantRemovalContextSchema, participantRemovalReadRowSchema, participantRemovalDeletedRowSchema,
  participantRemovalParametersSchema, participantRemovalAfterSchema, participantRemovalResultSchema,
  reviewedParticipantRemovalSchema, participantRemovalParametersFromArgs, participantRemovalAfter, participantRemovalResultMatches,
};
