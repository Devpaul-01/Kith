const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('./auth.validator');
const { BusinessRuleError, ValidationError } = require('../utils/errors');
const { containerCreationBudgetSchema, containerCreationDateSchema, utcCalendarDate } = require('./workspace.validator');

// set_target replaces a participant's BASE contributor target (cycle_id IS NULL) in the workspace base
// currency. The currency is derived from the workspace, never supplied by the model. For recurring pools
// the base target is only copied into cycles generated AFTER the change; per-cycle targets that already
// exist are never touched, and the card and receipt say so with the exact stored count.
const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const currency = z.enum(SUPPORTED_CURRENCIES);
const SCOPES = Object.freeze({ event: 'event_target', recurring: 'recurring_base_target' });
const TARGET_SET_SUMMARY = 'Set the selected participant\'s contribution target.';

const targetSetArgumentsSchema = z.object({
  amount: containerCreationBudgetSchema,
  due_date: containerCreationDateSchema.nullable().optional(),
}).strict();
const targetSetSelectionSchema = z.object({
  container_id: uuid.transform((id) => id.toLowerCase()), participant_id: uuid.transform((id) => id.toLowerCase()),
}).strict();
const targetSetParametersSchema = z.object({
  container_id: uuid, participant_id: uuid, target_amount: containerCreationBudgetSchema,
  target_currency: currency, due_date: containerCreationDateSchema.nullable(),
}).strict();
const targetSetCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, participantId: uuid, callerId: uuid, userId: uuid,
}).strict();

// Stored targets may predate today's limits, so snapshots enforce structure only.
const storedAmount = z.number().positive().max(9999999999999.99);
const storedCurrency = z.string().min(1).max(10);
const storedDate = z.string().date().nullable();
const currentTargetSchema = z.object({
  target_id: uuid, target_amount: storedAmount, target_currency: storedCurrency, due_date: storedDate, set_at: timestamp,
}).strict();
const targetSetContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'), workspace_base_currency: currency,
  container_id: uuid, container_name: z.string().min(1).max(500), container_type: z.enum(['event', 'recurring']),
  container_status: z.literal('active'), enable_money: z.literal(true), container_updated_at: timestamp,
  participant: z.object({
    participant_id: uuid, workspace_member_id: uuid, display_name: z.string().min(1).max(500),
    selected_member_role: z.enum(['admin', 'member']), selected_member_proxy: z.boolean(), money_enabled: z.literal(true),
  }).strict(),
  current_target: currentTargetSchema.nullable(),
  // Per-cycle target rows already generated for this participant; they are never changed by this tool.
  generated_cycle_target_count: z.number().int().min(0),
}).strict();

const previousTargetSchema = z.object({
  target_id: uuid, target_amount: storedAmount, target_currency: storedCurrency, due_date: storedDate,
}).strict();
const targetSetStateSchema = z.object({
  participant_id: uuid, container_id: uuid, workspace_member_id: uuid,
  target_amount: containerCreationBudgetSchema, target_currency: currency, due_date: containerCreationDateSchema.nullable(),
  previous_target: previousTargetSchema.nullable(), scope: z.enum(Object.values(SCOPES)),
  existing_cycle_targets_unchanged: z.number().int().min(0),
}).strict();
const targetSetAfterSchema = targetSetStateSchema;
const targetSetResultSchema = targetSetStateSchema;

// Rows returned by set_contributor_target_atomic (to_jsonb of contributor_targets).
const rpcNewTargetSchema = z.object({
  id: uuid, container_participant_id: uuid, container_id: uuid, workspace_member_id: uuid, cycle_id: z.null(),
  target_amount: z.number(), target_currency: z.string(), due_date: z.string().date().nullable(),
  is_current: z.literal(true), set_by: uuid,
}).passthrough();
const rpcPreviousTargetSchema = z.object({
  id: uuid, container_participant_id: uuid, container_id: uuid, workspace_member_id: uuid, cycle_id: z.null(),
  target_amount: z.number(), target_currency: z.string(), due_date: z.string().date().nullable(), is_current: z.literal(false),
}).passthrough();
const rpcResultSchema = z.object({ new_target: rpcNewTargetSchema, previous_target: rpcPreviousTargetSchema.nullable() }).passthrough();

const sameTarget = (current, parameters) => current !== null && current.target_amount === parameters.target_amount
  && current.target_currency === parameters.target_currency && current.due_date === parameters.due_date;

/** Time-independent parameters from the selection and the model's arguments; fails on any rule violation. */
function targetSetParametersFromArgs(selection, args) {
  const context = targetSetContextSchema.parse(selection);
  const requested = targetSetArgumentsSchema.parse(args);
  const parameters = targetSetParametersSchema.parse({
    container_id: context.container_id, participant_id: context.participant.participant_id,
    target_amount: requested.amount, target_currency: context.workspace_base_currency, due_date: requested.due_date ?? null });
  if (sameTarget(context.current_target, parameters)) throw new ValidationError('The participant already has exactly this target');
  return parameters;
}

/** The stored previous target, the exact new base-currency target and what is left untouched. */
function targetSetAfter(selection, parameters) {
  const context = targetSetContextSchema.parse(selection);
  const requested = targetSetParametersSchema.parse(parameters);
  if (requested.container_id !== context.container_id || requested.participant_id !== context.participant.participant_id) {
    throw new ValidationError('Participant target mismatch');
  }
  if (requested.target_currency !== context.workspace_base_currency) {
    throw new BusinessRuleError('Targets are set in the workspace base currency only');
  }
  if (sameTarget(context.current_target, requested)) throw new ValidationError('The participant already has exactly this target');
  const { current_target: current } = context;
  return targetSetStateSchema.parse({
    participant_id: requested.participant_id, container_id: requested.container_id,
    workspace_member_id: context.participant.workspace_member_id,
    target_amount: requested.target_amount, target_currency: requested.target_currency, due_date: requested.due_date,
    previous_target: current === null ? null : { target_id: current.target_id, target_amount: current.target_amount,
      target_currency: current.target_currency, due_date: current.due_date },
    scope: context.container_type === 'recurring' ? SCOPES.recurring : SCOPES.event,
    existing_cycle_targets_unchanged: context.generated_cycle_target_count,
  });
}

/** Clock-dependent, so it runs only when a card is drafted and never when stored records are re-parsed. */
function assertTargetDueDateNotPast(dueDate, now = new Date()) {
  if (dueDate !== null && dueDate < utcCalendarDate(now)) throw new ValidationError('The target due date cannot be in the past');
}

/**
 * Certifies the RPC's answer against the reviewed card. It never trusts the model or the reviewed row
 * alone: the new row must be the exact reviewed target for this participant, and the row the RPC
 * superseded must be exactly the stored previous target that was reviewed. Anything else throws.
 */
function targetSetResultFromRpc(reviewed, parameters, rpcResult) {
  const context = targetSetContextSchema.parse(reviewed);
  const expected = targetSetAfter(context, parameters);
  const rpc = rpcResultSchema.parse(rpcResult);
  const row = rpc.new_target;
  if (row.container_participant_id !== expected.participant_id || row.container_id !== expected.container_id
      || row.workspace_member_id !== expected.workspace_member_id || row.set_by !== context.actor_member_id
      || row.target_amount !== expected.target_amount || row.target_currency !== expected.target_currency
      || row.due_date !== expected.due_date) throw new ValidationError('Target result does not match the reviewed target');
  const before = expected.previous_target;
  const previous = rpc.previous_target;
  const previousMatches = before === null ? previous === null
    : previous !== null && previous.id === before.target_id && previous.target_amount === before.target_amount
      && previous.target_currency === before.target_currency && previous.due_date === before.due_date
      && previous.container_participant_id === expected.participant_id;
  if (!previousMatches) throw new ValidationError('The superseded target does not match the reviewed previous target');
  return targetSetResultSchema.parse(expected);
}

function targetSetResultMatches(proposal, result) {
  const parsed = targetSetResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(proposal.after);
}

module.exports = {
  SCOPES, TARGET_SET_SUMMARY, targetSetArgumentsSchema, targetSetSelectionSchema, targetSetParametersSchema, targetSetCallerSchema,
  targetSetContextSchema, currentTargetSchema, previousTargetSchema, targetSetStateSchema, targetSetAfterSchema, targetSetResultSchema, rpcResultSchema,
  targetSetParametersFromArgs, targetSetAfter, assertTargetDueDateNotPast, targetSetResultFromRpc, targetSetResultMatches,
};
