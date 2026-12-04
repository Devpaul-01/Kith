const { z } = require('zod');
const { BusinessRuleError, ValidationError } = require('../utils/errors');

// Agent-specific allowlist for a participant row: tracking flags and display text only.
// exclude_from_public (public exposure), the member link, the container and the adder are never
// model-controlled, and a participant role label is display text that never alters workspace authority.
const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const unsupportedText = /[\u0000\uD800-\uDFFF]/u;
const clearableText = (max) => z.string().trim().max(max)
  .refine((value) => !unsupportedText.test(value), 'Text contains unsupported characters')
  .transform((value) => value || null).nullable();

const participantUpdateFieldShape = {
  money_enabled: z.boolean(), tasks_enabled: z.boolean(), role: clearableText(80), notes: clearableText(500),
};
// Field order is the canonical order of parameters, changes and audit metadata.
const PARTICIPANT_UPDATE_FIELDS = Object.freeze(Object.keys(participantUpdateFieldShape));
const optionalFields = Object.fromEntries(Object.entries(participantUpdateFieldShape).map(([key, field]) => [key, field.optional()]));
const atLeastOne = (value) => PARTICIPANT_UPDATE_FIELDS.some((key) => value[key] !== undefined);
const AT_LEAST_ONE_MESSAGE = 'At least one participant field to change is required';
const PARTICIPANT_UPDATE_SUMMARY = 'Update the selected participant.';

const participantUpdateArgumentsSchema = z.object(optionalFields).strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const participantUpdateTargetSchema = z.object({
  container_id: uuid.transform((id) => id.toLowerCase()), participant_id: uuid.transform((id) => id.toLowerCase()),
}).strict();
const participantUpdateParametersSchema = z.object({ container_id: uuid, participant_id: uuid, ...optionalFields })
  .strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const participantUpdateChangesSchema = z.object(optionalFields).strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const participantUpdateCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, participantId: uuid, callerId: uuid, userId: uuid,
}).strict();

// Stored text may predate today's limits, so the snapshot enforces structure only.
const nullableText = (max) => z.string().max(max).nullable();
const participantSnapshotSchema = z.object({
  participant_id: uuid, workspace_member_id: uuid, display_name: z.string().min(1).max(500),
  selected_member_role: z.enum(['admin', 'member']), selected_member_proxy: z.boolean(),
  money_enabled: z.boolean(), tasks_enabled: z.boolean(), role: nullableText(2000), notes: nullableText(10000),
  exclude_from_public: z.boolean(), added_at: timestamp,
}).strict();
const participantUpdateContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  container_id: uuid, container_name: z.string().min(1).max(500), container_type: z.enum(['event', 'recurring']),
  container_status: z.literal('active'), enable_money: z.boolean(), enable_tasks: z.boolean(), container_updated_at: timestamp,
  participant: participantSnapshotSchema,
  // Counts that gate disabling a flag; frozen with the card so any change makes it stale.
  open_task_count: z.number().int().min(0), paid_entry_count: z.number().int().min(0),
}).strict();
const participantUpdateReadRowSchema = z.object({
  id: uuid, container_id: uuid, workspace_member_id: uuid, role: nullableText(2000), notes: nullableText(10000),
  money_enabled: z.boolean(), tasks_enabled: z.boolean(), exclude_from_public: z.boolean(), added_at: timestamp,
}).strip();
const participantUpdateStateSchema = z.object({
  participant_id: uuid, container_id: uuid, workspace_member_id: uuid, money_enabled: z.boolean(), tasks_enabled: z.boolean(),
  role: nullableText(2000), notes: nullableText(10000), exclude_from_public: z.boolean(),
}).strict();
const participantUpdateAfterSchema = participantUpdateStateSchema;
const participantUpdateResultSchema = participantUpdateStateSchema;
const participantUpdateRowSchema = z.object({
  id: uuid, container_id: uuid, workspace_member_id: uuid, money_enabled: z.boolean(), tasks_enabled: z.boolean(),
  role: nullableText(2000), notes: nullableText(10000), exclude_from_public: z.boolean(),
}).passthrough();

/**
 * Time-independent rules for a reviewed change set; returns the exact stored changes in canonical
 * order or throws. Stored proposal records re-run it, so it never reads the clock or the database.
 */
function participantUpdateChanges(selection, requestedFields) {
  const context = participantUpdateContextSchema.parse(selection);
  const { participant: current } = context;
  const requested = participantUpdateParametersSchema.parse({
    container_id: context.container_id, participant_id: current.participant_id, ...requestedFields });
  const changes = {};
  for (const field of PARTICIPANT_UPDATE_FIELDS) {
    if (requested[field] === undefined) continue;
    if (requested[field] === current[field]) throw new ValidationError(`${field} already has that value`);
    changes[field] = requested[field];
  }
  if (changes.money_enabled === true && !context.enable_money) {
    throw new BusinessRuleError('Money tracking must be enabled in the selected container');
  }
  if (changes.tasks_enabled === true && !context.enable_tasks) {
    throw new BusinessRuleError('Task tracking must be enabled in the selected container');
  }
  if (changes.money_enabled === false && context.paid_entry_count > 0) {
    throw new BusinessRuleError('Cannot disable money tracking for a participant with confirmed (or resolved) ledger entries');
  }
  if (changes.tasks_enabled === false && context.open_task_count > 0) {
    throw new BusinessRuleError('Cannot disable task tracking for a participant who still has open assigned tasks');
  }
  return participantUpdateChangesSchema.parse(changes);
}

function participantUpdateParametersFromArgs(selection, args) {
  const context = participantUpdateContextSchema.parse(selection);
  const requested = participantUpdateArgumentsSchema.parse(args);
  const ordered = Object.fromEntries(PARTICIPANT_UPDATE_FIELDS.filter((field) => requested[field] !== undefined)
    .map((field) => [field, requested[field]]));
  participantUpdateChanges(context, ordered); // fail early on any business-rule violation
  return participantUpdateParametersSchema.parse({
    container_id: context.container_id, participant_id: context.participant.participant_id, ...ordered });
}

/** The complete participant row as it will be stored, so the card shows every column. */
function participantUpdateAfter(selection, parameters) {
  const context = participantUpdateContextSchema.parse(selection);
  const { container_id: containerId, participant_id: participantId, ...requested } = participantUpdateParametersSchema.parse(parameters);
  if (containerId !== context.container_id || participantId !== context.participant.participant_id) {
    throw new ValidationError('Participant update target mismatch');
  }
  const changes = participantUpdateChanges(context, requested);
  const { participant: current } = context;
  return participantUpdateStateSchema.parse({
    participant_id: participantId, container_id: containerId, workspace_member_id: current.workspace_member_id,
    money_enabled: changes.money_enabled ?? current.money_enabled, tasks_enabled: changes.tasks_enabled ?? current.tasks_enabled,
    role: changes.role !== undefined ? changes.role : current.role,
    notes: changes.notes !== undefined ? changes.notes : current.notes,
    exclude_from_public: current.exclude_from_public,
  });
}

function participantUpdateResultMatches(proposal, result) {
  const parsed = participantUpdateResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(proposal.after);
}

module.exports = {
  PARTICIPANT_UPDATE_FIELDS, PARTICIPANT_UPDATE_SUMMARY, participantUpdateArgumentsSchema, participantUpdateTargetSchema,
  participantUpdateParametersSchema, participantUpdateChangesSchema, participantUpdateCallerSchema,
  participantSnapshotSchema, participantUpdateContextSchema, participantUpdateReadRowSchema, participantUpdateStateSchema,
  participantUpdateAfterSchema, participantUpdateResultSchema, participantUpdateRowSchema,
  participantUpdateChanges, participantUpdateParametersFromArgs, participantUpdateAfter, participantUpdateResultMatches,
};
