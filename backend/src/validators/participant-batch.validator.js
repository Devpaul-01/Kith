const crypto = require('crypto');
const { z } = require('zod');
const { addParticipantsSchema } = require('./ledger.validator');
const { ValidationError, BusinessRuleError } = require('../utils/errors');

// Bounded multi-member participant addition. Roles and notes are display text with no
// workspace authority. Targets are deliberately not part of this effect (see set_target).
const PARTICIPANT_BATCH_MAX = 10;
const timestamp = z.string().max(35).datetime({ offset: true });
const uuid = z.string().uuid();
const fields = addParticipantsSchema.shape.participants.element.shape;
const unsupportedText = /[\u0000\uD800-\uDFFF]/u;
const clearableText = (max) => z.string().trim().max(max)
  .refine((value) => !unsupportedText.test(value), 'Text contains unsupported characters')
  .transform((value) => value || null).nullable();
const distinct = (values) => new Set(values).size === values.length;

const participantBatchTargetSchema = z.object({
  container_id: uuid.transform((id) => id.toLowerCase()),
  member_ids: z.array(uuid.transform((id) => id.toLowerCase())).min(1).max(PARTICIPANT_BATCH_MAX)
    .refine(distinct, 'Members must be distinct'),
}).strict();

// Model input: one entry per selected member, flags default to false.
const participantBatchEntryArgumentsSchema = z.object({
  workspace_member_id: fields.workspace_member_id, money_enabled: fields.money_enabled, tasks_enabled: fields.tasks_enabled,
  role: clearableText(80).optional(), notes: clearableText(500).optional(),
}).strict();
const participantBatchArgumentsSchema = z.object({
  participants: z.array(participantBatchEntryArgumentsSchema).min(1).max(PARTICIPANT_BATCH_MAX),
}).strict();

// Stored canonical row: every field present.
const participantBatchRowDataSchema = z.object({
  workspace_member_id: uuid, money_enabled: z.boolean(), tasks_enabled: z.boolean(),
  role: z.string().min(1).max(80).nullable(), notes: z.string().min(1).max(500).nullable(),
}).strict();
const participantBatchParametersSchema = z.object({
  container_id: uuid,
  participants: z.array(participantBatchRowDataSchema).min(1).max(PARTICIPANT_BATCH_MAX),
}).strict().refine((value) => distinct(value.participants.map((row) => row.workspace_member_id)), 'Members must be distinct');

const participantBatchMemberSchema = z.object({
  workspace_member_id: uuid, display_name: z.string().min(1).max(200), selected_member_role: z.enum(['member', 'admin']),
  selected_member_proxy: z.boolean(), selected_member_updated_at: timestamp,
}).strict();
const participantBatchContextSchema = z.object({
  workspace_id: uuid, workspace_name: z.string().min(1).max(200), workspace_updated_at: timestamp,
  actor_member_id: uuid, member_role: z.literal('admin'),
  container_id: uuid, container_name: z.string().min(1).max(200), container_type: z.enum(['event', 'recurring']),
  container_status: z.literal('active'), enable_money: z.boolean(), enable_tasks: z.boolean(), container_updated_at: timestamp,
  members: z.array(participantBatchMemberSchema).min(1).max(PARTICIPANT_BATCH_MAX),
}).strict().refine((value) => distinct(value.members.map((member) => member.workspace_member_id)), 'Members must be distinct');

const participantBatchStateSchema = z.object({
  participant_id: uuid, container_id: uuid, workspace_member_id: uuid, money_enabled: z.boolean(), tasks_enabled: z.boolean(),
  role: z.string().min(1).max(80).nullable(), notes: z.string().min(1).max(500).nullable(),
  exclude_from_public: z.literal(false), added_by: uuid,
}).strict();
const participantBatchRowSchema = participantBatchStateSchema.extend({ added_at: timestamp });
const participantBatchAfterRowSchema = participantBatchStateSchema.extend({ added_at: z.literal('on_approval') });
const participantBatchAfterSchema = z.object({
  participants: z.array(participantBatchAfterRowSchema).min(1).max(PARTICIPANT_BATCH_MAX),
}).strict();
const participantBatchResultSchema = z.object({
  participants: z.array(participantBatchRowSchema).min(1).max(PARTICIPANT_BATCH_MAX),
}).strict().refine((value) => new Set(value.participants.map((row) => row.added_at)).size === 1, 'Rows must share one timestamp');
const participantBatchCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, memberIds: z.array(uuid).min(1).max(PARTICIPANT_BATCH_MAX).refine(distinct),
  callerId: uuid, userId: uuid,
}).strict();
const reviewedParticipantBatchSchema = z.object({
  userId: uuid, proposalId: uuid, expected: participantBatchContextSchema,
}).strict();
const PARTICIPANT_BATCH_SUMMARY = 'Add the selected members to the selected container.';

/** Deterministic participation IDs: the proposal fixes every new row's UUID before approval. */
function participantBatchId(proposalId, memberId) {
  const bytes = crypto.createHash('sha256').update(`kith-participant-batch:${proposalId}:${memberId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Rows follow the reviewed selection order and must cover exactly the selected members. */
function participantBatchParametersFromArgs(selection, args) {
  const selected = participantBatchContextSchema.parse(selection);
  const { participants } = participantBatchArgumentsSchema.parse(args);
  const selectedIds = selected.members.map((member) => member.workspace_member_id);
  const requestedIds = participants.map((row) => row.workspace_member_id);
  if (!distinct(requestedIds) || requestedIds.length !== selectedIds.length || !requestedIds.every((id) => selectedIds.includes(id))) {
    throw new ValidationError('Participants must cover exactly the selected members');
  }
  return participantBatchParametersSchema.parse({
    container_id: selected.container_id,
    participants: selectedIds.map((id) => {
      const row = participants.find((entry) => entry.workspace_member_id === id);
      return { workspace_member_id: id, money_enabled: row.money_enabled, tasks_enabled: row.tasks_enabled,
        role: row.role ?? null, notes: row.notes ?? null };
    }),
  });
}

function participantBatchAfter(selection, parameters, proposalId) {
  const selected = participantBatchContextSchema.parse(selection);
  const requested = participantBatchParametersSchema.parse(parameters);
  const selectedIds = selected.members.map((member) => member.workspace_member_id);
  if (requested.container_id !== selected.container_id
      || JSON.stringify(requested.participants.map((row) => row.workspace_member_id)) !== JSON.stringify(selectedIds)) {
    throw new ValidationError('Participants must cover exactly the selected members');
  }
  for (const row of requested.participants) {
    if ((row.money_enabled && !selected.enable_money) || (row.tasks_enabled && !selected.enable_tasks)) {
      throw new BusinessRuleError('Participant tracking must be enabled in the selected container');
    }
  }
  return participantBatchAfterSchema.parse({
    participants: requested.participants.map((row) => ({
      participant_id: participantBatchId(proposalId, row.workspace_member_id), container_id: requested.container_id,
      ...row, exclude_from_public: false, added_by: selected.actor_member_id, added_at: 'on_approval',
    })),
  });
}

function participantBatchResultMatches(proposal, result) {
  const parsed = participantBatchResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(participantBatchAfterSchema.parse({
    participants: parsed.data.participants.map((row) => ({ ...row, added_at: 'on_approval' })),
  })) === JSON.stringify(proposal.after);
}

/** Maps a stored row to the receipt shape (participant_id from the row id). */
function participantBatchRowState(row) {
  return Object.fromEntries(Object.keys(participantBatchRowSchema.shape)
    .map((field) => [field, field === 'participant_id' ? row?.id : row?.[field]]));
}

module.exports = {
  PARTICIPANT_BATCH_MAX, PARTICIPANT_BATCH_SUMMARY, participantBatchTargetSchema, participantBatchArgumentsSchema,
  participantBatchRowDataSchema, participantBatchParametersSchema, participantBatchContextSchema, participantBatchStateSchema,
  participantBatchRowSchema, participantBatchAfterSchema, participantBatchResultSchema, participantBatchCallerSchema,
  reviewedParticipantBatchSchema, participantBatchId, participantBatchParametersFromArgs, participantBatchAfter,
  participantBatchResultMatches, participantBatchRowState,
};
