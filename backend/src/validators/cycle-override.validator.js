const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('./auth.validator');
const { BusinessRuleError, ValidationError } = require('../utils/errors');
const { containerCreationBudgetSchema } = require('./workspace.validator');
const { currentTargetSchema, previousTargetSchema } = require('./participant-target.validator');

// override_cycle acts on ONE existing upcoming/open cycle of an active recurring pool:
//  - pause_pool:    the cycle becomes `skipped` (reminders, auto-open, the dashboard "current cycle" and
//                   carry-forward ignore it); its generated member targets and ledger entries are kept.
//  - skip_member:   one member's current target for that cycle is superseded and not replaced.
//  - adjust_target: one member's current target for that cycle is superseded and replaced by a new
//                   workspace-base-currency target with the same due date.
// The member comes only from the client selection, the currency only from the workspace.
const uuid = z.string().uuid();
const date = z.string().date();
const currency = z.enum(SUPPORTED_CURRENCIES);
const OVERRIDE_TYPES = Object.freeze(['pause_pool', 'skip_member', 'adjust_target']);
const EFFECTS = Object.freeze({ pause_pool: 'cycle_skipped_member_targets_kept', skip_member: 'member_target_removed',
  adjust_target: 'member_target_replaced' });
const CYCLE_OVERRIDE_SUMMARY = 'Apply the selected override to the selected cycle.';
const unsupportedText = /[\u0000\uD800-\uDFFF]/u;
const reason = z.string().trim().min(1).max(500).refine((value) => !unsupportedText.test(value), 'Text contains unsupported characters');

const cycleOverrideArgumentsSchema = z.object({
  override_type: z.enum(OVERRIDE_TYPES), amount: containerCreationBudgetSchema.optional(), reason,
}).strict().superRefine((value, ctx) => {
  if ((value.override_type === 'adjust_target') !== (value.amount !== undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'An amount is required for adjust_target and not allowed otherwise' });
  }
});
const cycleOverrideSelectionSchema = z.object({
  container_id: uuid.transform((id) => id.toLowerCase()), cycle_id: uuid.transform((id) => id.toLowerCase()),
  participant_id: uuid.transform((id) => id.toLowerCase()).optional(),
}).strict();

const cycleSchema = z.object({
  cycle_id: uuid, cycle_number: z.number().int().min(1), cycle_start: date, cycle_end: date,
  status: z.enum(['upcoming', 'open']), paid_entry_count: z.number().int().min(0),
}).strict();
const participantSchema = z.object({
  participant_id: uuid, workspace_member_id: uuid, display_name: z.string().min(1).max(500),
  selected_member_role: z.enum(['admin', 'member']), selected_member_proxy: z.boolean(), money_enabled: z.literal(true),
  paid_entry_count: z.number().int().min(0), current_target: currentTargetSchema,
}).strict();
const cycleOverrideCallerSchema = z.object({
  workspaceId: uuid, containerId: uuid, cycleId: uuid, participantId: uuid.nullable(), callerId: uuid, userId: uuid,
}).strict();
const cycleOverrideContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'), workspace_base_currency: currency,
  container_id: uuid, container_name: z.string().min(1).max(500), container_type: z.literal('recurring'),
  container_status: z.literal('active'), container_updated_at: z.string().datetime({ offset: true }),
  cycle: cycleSchema, participant: participantSchema.nullable(),
}).strict();

const cycleOverrideParametersSchema = z.object({
  container_id: uuid, cycle_id: uuid, override_type: z.enum(OVERRIDE_TYPES), participant_id: uuid.nullable(),
  new_target: containerCreationBudgetSchema.nullable(), new_currency: currency.nullable(), reason,
}).strict().superRefine((value, ctx) => {
  const member = value.override_type !== 'pause_pool';
  const adjust = value.override_type === 'adjust_target';
  if ((value.participant_id !== null) !== member || (value.new_target !== null) !== adjust || (value.new_currency !== null) !== adjust) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Override parameters do not match the override type' });
  }
});

const newTargetSchema = z.object({
  target_amount: containerCreationBudgetSchema, target_currency: currency, due_date: z.string().date().nullable(),
}).strict();
const cycleOverrideStateSchema = z.object({
  container_id: uuid, cycle_id: uuid, cycle_number: z.number().int().min(1), cycle_start: date, cycle_end: date,
  override_type: z.enum(OVERRIDE_TYPES), cycle_status_before: z.enum(['upcoming', 'open']),
  cycle_status_after: z.enum(['upcoming', 'open', 'skipped']), participant_id: uuid.nullable(), workspace_member_id: uuid.nullable(),
  previous_target: previousTargetSchema.nullable(), new_target: newTargetSchema.nullable(),
  effect: z.enum(Object.values(EFFECTS)), reason,
}).strict();
const cycleOverrideAfterSchema = cycleOverrideStateSchema;
const cycleOverrideResultSchema = cycleOverrideStateSchema;

// Rows returned by apply_cycle_override_atomic.
const rpcTarget = z.object({
  id: uuid, container_participant_id: uuid, container_id: uuid, workspace_member_id: uuid, cycle_id: uuid,
  target_amount: z.number(), target_currency: z.string(), due_date: z.string().date().nullable(), is_current: z.boolean(), set_by: uuid,
}).passthrough();
const rpcResultSchema = z.object({
  applied: z.literal(true),
  override: z.object({ id: uuid, container_id: uuid, cycle_start: date, override_type: z.enum(OVERRIDE_TYPES), member_id: uuid.nullable(),
    new_target: z.number().nullable(), new_currency: z.string().nullable(), reason: z.string().nullable(), created_by: uuid }).passthrough(),
  cycle: z.object({ id: uuid, container_id: uuid, cycle_start: date, status: z.string() }).passthrough(),
  previous_target: rpcTarget.nullable(), new_target: rpcTarget.nullable(),
}).passthrough();

/** Rules checked on the frozen snapshot, shared by drafting, the loop binding and stored-record re-parsing. */
function assertOverrideAllowed(context, type, amount) {
  const { cycle, participant } = context;
  if (type === 'pause_pool') {
    if (participant !== null) throw new ValidationError('Pausing is cycle-wide; do not select a participant');
    if (cycle.paid_entry_count > 0) throw new BusinessRuleError('A cycle with confirmed or resolved payments cannot be paused');
    return;
  }
  if (participant === null) throw new ValidationError('A participant selection is required for this override');
  if (type === 'skip_member' && participant.paid_entry_count > 0) {
    throw new BusinessRuleError('A member who has already paid in this cycle cannot be skipped');
  }
  if (type === 'adjust_target') {
    const current = participant.current_target;
    if (current.target_currency === context.workspace_base_currency && current.target_amount === amount) {
      throw new ValidationError('The member already has exactly this target in this cycle');
    }
  }
}

function cycleOverrideParametersFromArgs(selection, args) {
  const context = cycleOverrideContextSchema.parse(selection);
  const request = cycleOverrideArgumentsSchema.parse(args);
  assertOverrideAllowed(context, request.override_type, request.amount);
  const adjust = request.override_type === 'adjust_target';
  return cycleOverrideParametersSchema.parse({
    container_id: context.container_id, cycle_id: context.cycle.cycle_id, override_type: request.override_type,
    participant_id: context.participant?.participant_id ?? null,
    new_target: adjust ? request.amount : null, new_currency: adjust ? context.workspace_base_currency : null, reason: request.reason });
}

/** Exactly what the card promises: the cycle status afterwards and the one member target that changes. */
function cycleOverrideAfter(selection, parameters) {
  const context = cycleOverrideContextSchema.parse(selection);
  const requested = cycleOverrideParametersSchema.parse(parameters);
  if (requested.container_id !== context.container_id || requested.cycle_id !== context.cycle.cycle_id
      || requested.participant_id !== (context.participant?.participant_id ?? null)) throw new ValidationError('Cycle override mismatch');
  if (requested.new_currency !== null && requested.new_currency !== context.workspace_base_currency) {
    throw new BusinessRuleError('Targets are set in the workspace base currency only');
  }
  assertOverrideAllowed(context, requested.override_type, requested.new_target ?? undefined);
  const { cycle, participant } = context;
  const pause = requested.override_type === 'pause_pool';
  const previous = participant?.current_target;
  return cycleOverrideStateSchema.parse({
    container_id: context.container_id, cycle_id: cycle.cycle_id, cycle_number: cycle.cycle_number, cycle_start: cycle.cycle_start,
    cycle_end: cycle.cycle_end, override_type: requested.override_type, cycle_status_before: cycle.status,
    cycle_status_after: pause ? 'skipped' : cycle.status, participant_id: participant?.participant_id ?? null,
    workspace_member_id: participant?.workspace_member_id ?? null,
    previous_target: previous ? { target_id: previous.target_id, target_amount: previous.target_amount,
      target_currency: previous.target_currency, due_date: previous.due_date } : null,
    new_target: requested.override_type === 'adjust_target'
      ? { target_amount: requested.new_target, target_currency: requested.new_currency, due_date: previous.due_date } : null,
    effect: EFFECTS[requested.override_type], reason: requested.reason });
}

/**
 * Certifies the RPC's answer against the reviewed card: the override row, the cycle row and both target rows
 * must be exactly what was reviewed. Anything else throws and the write is treated as indeterminate.
 */
function cycleOverrideResultFromRpc(reviewed, parameters, rpcResult) {
  const context = cycleOverrideContextSchema.parse(reviewed);
  const expected = cycleOverrideAfter(context, parameters);
  const rpc = rpcResultSchema.parse(rpcResult);
  const { override, cycle, previous_target: previous, new_target: replacement } = rpc;
  const pause = expected.override_type === 'pause_pool';
  const adjust = expected.override_type === 'adjust_target';
  const fail = () => { throw new ValidationError('Cycle override result does not match the reviewed override'); };
  if (override.container_id !== expected.container_id || override.cycle_start !== expected.cycle_start
      || override.override_type !== expected.override_type || override.member_id !== expected.workspace_member_id
      || override.reason !== expected.reason || override.created_by !== context.actor_member_id
      || override.new_target !== (adjust ? expected.new_target.target_amount : null)
      || override.new_currency !== (adjust ? expected.new_target.target_currency : null)) fail();
  if (cycle.id !== expected.cycle_id || cycle.container_id !== expected.container_id || cycle.cycle_start !== expected.cycle_start
      || cycle.status !== expected.cycle_status_after) fail();
  if (pause) {
    if (previous !== null || replacement !== null) fail();
  } else {
    const before = expected.previous_target;
    if (previous === null || previous.id !== before.target_id || previous.is_current !== false || previous.cycle_id !== expected.cycle_id
        || previous.container_participant_id !== expected.participant_id || previous.workspace_member_id !== expected.workspace_member_id
        || previous.target_amount !== before.target_amount || previous.target_currency !== before.target_currency
        || previous.due_date !== before.due_date) fail();
    if (!adjust) {
      if (replacement !== null) fail();
    } else if (replacement === null || replacement.cycle_id !== expected.cycle_id || replacement.container_id !== expected.container_id
        || replacement.container_participant_id !== expected.participant_id || replacement.workspace_member_id !== expected.workspace_member_id
        || replacement.is_current !== true || replacement.set_by !== context.actor_member_id
        || replacement.target_amount !== expected.new_target.target_amount || replacement.target_currency !== expected.new_target.target_currency
        || replacement.due_date !== expected.new_target.due_date || replacement.id === previous.id) fail();
  }
  return cycleOverrideResultSchema.parse(expected);
}

function cycleOverrideResultMatches(proposal, result) {
  const parsed = cycleOverrideResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(proposal.after);
}

module.exports = {
  OVERRIDE_TYPES, EFFECTS, CYCLE_OVERRIDE_SUMMARY, cycleOverrideArgumentsSchema, cycleOverrideSelectionSchema, cycleOverrideCallerSchema, cycleOverrideContextSchema,
  cycleOverrideParametersSchema, cycleOverrideStateSchema, cycleOverrideAfterSchema, cycleOverrideResultSchema, rpcResultSchema,
  cycleOverrideParametersFromArgs, cycleOverrideAfter, cycleOverrideResultFromRpc, cycleOverrideResultMatches,
};
