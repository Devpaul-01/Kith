const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('./auth.validator');
const { ValidationError } = require('../utils/errors');
const {
  supportedContainerCreationText, containerCreationBudgetSchema, containerCreationDateSchema,
  containerCreationCategorySchema, utcCalendarDate,
} = require('./workspace.validator');

// Agent-specific allowlist. It is deliberately narrower than the admin route's:
// no cover photos (uploads are UI-only), no public token or link, no budget
// currency (base currency only), and tracking flags can only be turned on.
const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();

const requiredText = (max, min = 1) => supportedContainerCreationText(z.string().trim().min(min).max(max));
const clearableText = (max) => supportedContainerCreationText(z.string().trim().max(max))
  .transform((value) => value || null).nullable();

// Field order is the canonical order of parameters, changes and results.
const containerUpdateFieldShape = {
  name: requiredText(100, 2),
  subtitle: clearableText(200),
  description: clearableText(2000),
  event_date: containerCreationDateSchema.nullable(),
  event_type: clearableText(80),
  event_type_category: containerCreationCategorySchema,
  recurrence_end: containerCreationDateSchema.nullable(),
  carry_forward_unpaid: z.boolean(),
  budget_target: containerCreationBudgetSchema.nullable(),
  public_show_names: z.boolean(),
  enable_money: z.literal(true),
  enable_tasks: z.literal(true),
};
const CONTAINER_UPDATE_FIELDS = Object.freeze(Object.keys(containerUpdateFieldShape));
// budget_currency is derived from budget_target and only appears in changes.
const CONTAINER_UPDATE_CHANGE_FIELDS = Object.freeze([
  ...CONTAINER_UPDATE_FIELDS.slice(0, CONTAINER_UPDATE_FIELDS.indexOf('budget_target') + 1),
  'budget_currency', ...CONTAINER_UPDATE_FIELDS.slice(CONTAINER_UPDATE_FIELDS.indexOf('budget_target') + 1),
]);
const EVENT_ONLY_FIELDS = Object.freeze(['event_date', 'event_type', 'event_type_category']);
const RECURRING_ONLY_FIELDS = Object.freeze(['recurrence_end', 'carry_forward_unpaid']);

const optionalFields = Object.fromEntries(Object.entries(containerUpdateFieldShape).map(([key, field]) => [key, field.optional()]));
const atLeastOne = (value) => Object.keys(value).some((key) => CONTAINER_UPDATE_FIELDS.includes(key) && value[key] !== undefined);
const AT_LEAST_ONE_MESSAGE = 'At least one container field to change is required';

const containerUpdateArgumentsSchema = z.object(optionalFields).strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const containerUpdateTargetSchema = z.object({
  container_id: uuid.transform((id) => id.toLowerCase()),
}).strict();
const containerUpdateParametersSchema = z.object({ container_id: uuid, ...optionalFields })
  .strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const containerUpdateChangesSchema = z.object({
  ...optionalFields, budget_currency: z.enum(SUPPORTED_CURRENCIES).nullable().optional(),
}).strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const containerUpdateCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, callerId: uuid, userId: uuid,
}).strict();

const nullableDate = containerCreationDateSchema.nullable();
const containerUpdateSnapshotShape = {
  container_id: uuid, name: z.string().min(1).max(200), subtitle: z.string().max(2000).nullable(),
  description: z.string().max(2000).nullable(), container_type: z.enum(['event', 'recurring']),
  status: z.literal('active'), event_date: nullableDate, event_type: z.string().max(2000).nullable(),
  event_type_category: containerCreationCategorySchema, recurrence_start: nullableDate, recurrence_end: nullableDate,
  carry_forward_unpaid: z.boolean(), budget_target: z.number().positive().nullable(),
  budget_currency: z.enum(SUPPORTED_CURRENCIES).nullable(), public_show_names: z.boolean(),
  enable_money: z.boolean(), enable_tasks: z.boolean(), updated_at: timestamp,
};
const updatableContainerSchema = z.object(containerUpdateSnapshotShape).strict();
const containerUpdateContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  workspace_base_currency: z.enum(SUPPORTED_CURRENCIES), container: updatableContainerSchema,
}).strict();
const { container_id: _containerId, status: _status, updated_at: _updatedAt, ...columnShape } = containerUpdateSnapshotShape;
const containerUpdateReadRowSchema = z.object({
  id: uuid, workspace_id: uuid, ...columnShape,
  // Legacy rows may predate the column default; the context reports them as 'other'.
  event_type_category: containerCreationCategorySchema.nullable(),
  status: z.enum(['active', 'completed', 'archived', 'cancelled']), updated_at: timestamp, deleted_at: z.null(),
}).strip();
const containerUpdateWorkspaceRowSchema = z.object({
  id: uuid, base_currency: z.enum(SUPPORTED_CURRENCIES), deleted_at: z.null(),
}).strip();
const containerUpdateAfterSchema = z.object({
  container_id: uuid, changes: containerUpdateChangesSchema, updated_at: z.literal('on_approval'),
}).strict();
const containerUpdateResultSchema = z.object({
  container_id: uuid, changes: containerUpdateChangesSchema, updated_at: timestamp,
}).strict();
const containerUpdateRowSchema = z.object({
  id: uuid, status: z.literal('active'), updated_at: timestamp,
}).passthrough();
const CONTAINER_UPDATE_SUMMARY = 'Update the selected container.';

/**
 * Time-independent rules for a reviewed change set. Returns the exact stored
 * changes (including the derived budget currency) in canonical order, or throws
 * ValidationError. It must not read the clock: stored proposal records re-run it.
 */
function containerUpdateChanges(selection, fields) {
  const { container: current, workspace_base_currency: baseCurrency } = containerUpdateContextSchema.parse(selection);
  const requested = containerUpdateParametersSchema.parse({ container_id: current.container_id, ...fields });
  const provided = CONTAINER_UPDATE_FIELDS.filter((field) => requested[field] !== undefined);
  const fail = (message) => { throw new ValidationError(message); };

  for (const field of provided) {
    if (EVENT_ONLY_FIELDS.includes(field) && current.container_type !== 'event') fail(`${field} only applies to event containers`);
    if (RECURRING_ONLY_FIELDS.includes(field) && current.container_type !== 'recurring') fail(`${field} only applies to recurring pools`);
  }
  if (requested.enable_money !== undefined && current.enable_money) fail('Money tracking is already enabled');
  if (requested.enable_tasks !== undefined && current.enable_tasks) fail('Task tracking is already enabled');
  if (requested.budget_target !== undefined) {
    if (current.budget_currency !== null && current.budget_currency !== baseCurrency) {
      fail('A budget in another currency cannot be changed here; only base-currency budgets are supported');
    }
    if (requested.budget_target !== null && !(requested.enable_money ?? current.enable_money)) {
      fail('A budget requires money tracking to be enabled');
    }
  }
  if (requested.recurrence_end !== undefined && requested.recurrence_end !== null
      && requested.recurrence_end < current.recurrence_start) {
    fail('recurrence_end must not be before the pool start');
  }

  const next = {};
  for (const field of provided) next[field] = requested[field];
  if (requested.budget_target !== undefined) next.budget_currency = requested.budget_target === null ? null : baseCurrency;
  const changes = {};
  for (const field of CONTAINER_UPDATE_CHANGE_FIELDS) {
    if (next[field] === undefined) continue;
    if (next[field] === current[field]) fail(`${field} already has that value`);
    changes[field] = next[field];
  }
  return containerUpdateChangesSchema.parse(changes);
}

function containerUpdateParametersFromArgs(selection, args) {
  const selected = containerUpdateContextSchema.parse(selection);
  const fields = containerUpdateArgumentsSchema.parse(args);
  const ordered = Object.fromEntries(CONTAINER_UPDATE_FIELDS.filter((field) => fields[field] !== undefined)
    .map((field) => [field, fields[field]]));
  containerUpdateChanges(selected, ordered); // fail early on any business-rule violation
  return containerUpdateParametersSchema.parse({ container_id: selected.container.container_id, ...ordered });
}

function containerUpdateAfter(selection, parameters) {
  const selected = containerUpdateContextSchema.parse(selection);
  const { container_id: containerId, ...fields } = containerUpdateParametersSchema.parse(parameters);
  return containerUpdateAfterSchema.parse({
    container_id: containerId, changes: containerUpdateChanges(selected, fields), updated_at: 'on_approval',
  });
}

function containerUpdateResultMatches(proposal, result) {
  const parsed = containerUpdateResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(containerUpdateAfterSchema.parse({ ...parsed.data, updated_at: 'on_approval' }))
    === JSON.stringify(proposal.after);
}

/** Clock-dependent: ending a pool in the past would silently stop all generation. */
function recurrenceEndIsInPast(recurrenceEnd, now = new Date()) {
  return recurrenceEnd !== null && recurrenceEnd < utcCalendarDate(now);
}

module.exports = {
  CONTAINER_UPDATE_FIELDS, CONTAINER_UPDATE_CHANGE_FIELDS, CONTAINER_UPDATE_SUMMARY,
  containerUpdateArgumentsSchema, containerUpdateTargetSchema, containerUpdateParametersSchema,
  containerUpdateChangesSchema, containerUpdateCallerSchema, updatableContainerSchema,
  containerUpdateContextSchema, containerUpdateReadRowSchema, containerUpdateWorkspaceRowSchema,
  containerUpdateAfterSchema, containerUpdateResultSchema, containerUpdateRowSchema,
  containerUpdateChanges, containerUpdateParametersFromArgs, containerUpdateAfter,
  containerUpdateResultMatches, recurrenceEndIsInPast,
};
