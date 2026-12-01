const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('./auth.validator');
const { selfLedgerAmountSchema } = require('./ledger.validator');

// add_correction records an ADDITIONAL, POSITIVE, CONFIRMED correction entry
// linked to one confirmed source contribution. It never edits, replaces or
// reverses the source, never records a negative adjustment, and never computes
// totals. The model supplies only the positive amount and a note.
const uuid = z.string().uuid();

// Client-selected IDs are normalized so they compare equal to the stored context.
const normalizedUuid = z.string().uuid().transform((id) => id.toLowerCase());
const correctionTargetSchema = z.object({
  container_id: normalizedUuid,
  entry_id: normalizedUuid,
}).strict();

const CORRECTION_NOTE_MIN = 10;
const CORRECTION_NOTE_MAX = 500;
const correctionDataSchema = z.object({
  amount: selfLedgerAmountSchema,
  note: z.string().trim().min(CORRECTION_NOTE_MIN).max(CORRECTION_NOTE_MAX),
}).strict();

// The confirmed source contribution exactly as reviewed. Confirmed rows are
// immutable except status transitions and proofs (database trigger), so every
// field here is stable until the entry is disputed.
const correctionSourceSchema = z.object({
  entry_id: uuid,
  workspace_id: uuid,
  container_id: uuid,
  contributor_id: uuid,
  entry_type: z.literal('contribution'),
  original_amount: selfLedgerAmountSchema,
  original_currency: z.enum(SUPPORTED_CURRENCIES),
  base_amount: selfLedgerAmountSchema,
  payment_method: z.enum(['cash', 'bank_transfer', 'mobile_money', 'other']).nullable(),
  note: z.string().max(500).nullable(),
  cycle_id: z.null(),
  is_crypto: z.literal(false),
  status: z.literal('confirmed'),
  corrects_entry_id: z.null(),
  recorded_by: uuid,
  recorded_at: z.string().datetime({ offset: true }),
  confirmed_at: z.string().datetime({ offset: true }),
  confirmed_by: uuid,
}).strict();

const correctionContextSchema = correctionSourceSchema.extend({
  base_currency: z.enum(SUPPORTED_CURRENCIES),
  container_name: z.string().min(1).max(200),
  container_type: z.literal('event'),
  container_status: z.literal('active'),
  enable_money: z.literal(true),
  container_updated_at: z.string().datetime({ offset: true }),
  actor_member_id: uuid,
  member_role: z.literal('admin'),
  contributor_display_name: z.string().min(1).max(100),
  contributor_role: z.enum(['member', 'admin']),
  participant_id: uuid,
  money_enabled: z.literal(true),
}).strict();

// The correction entry that approval would create (plan) and that the service
// returned (result). Identity, recorded time and confirmation time come from
// the database at execution; the plan marks confirmation as on_approval.
const correctionPlanSchema = z.object({
  entry_type: z.literal('correction'),
  corrects_entry_id: uuid,
  container_id: uuid,
  contributor_id: uuid,
  original_amount: selfLedgerAmountSchema,
  original_currency: z.enum(SUPPORTED_CURRENCIES),
  base_amount: selfLedgerAmountSchema,
  note: z.string().min(CORRECTION_NOTE_MIN).max(CORRECTION_NOTE_MAX),
  payment_method: z.null(),
  cycle_id: z.null(),
  is_crypto: z.literal(false),
  status: z.literal('confirmed'),
  recorded_by: uuid,
  confirmed_by: uuid,
  confirmed_at: z.literal('on_approval'),
}).strict();

const correctionStateSchema = correctionPlanSchema.extend({
  entry_id: uuid,
  recorded_at: z.string().datetime({ offset: true }),
  confirmed_at: z.string().datetime({ offset: true }),
}).strict();

const correctionParametersSchema = z.object({
  container_id: uuid,
  source_entry_id: uuid,
  amount: selfLedgerAmountSchema,
  note: z.string().min(CORRECTION_NOTE_MIN).max(CORRECTION_NOTE_MAX),
}).strict();

function correctionContextMatches(selection) {
  const parsed = correctionContextSchema.safeParse(selection);
  return parsed.success
    && parsed.data.original_currency === parsed.data.base_currency
    && parsed.data.original_amount === parsed.data.base_amount;
}

function correctionParametersFromArgs(selection, args) {
  const selected = correctionContextSchema.parse(selection);
  const requested = correctionDataSchema.parse(args);
  return correctionParametersSchema.parse({
    container_id: selected.container_id, source_entry_id: selected.entry_id,
    amount: requested.amount, note: requested.note,
  });
}

function correctionPlan(selection, parameters) {
  const selected = correctionContextSchema.parse(selection);
  const requested = correctionParametersSchema.parse(parameters);
  return correctionPlanSchema.parse({
    entry_type: 'correction', corrects_entry_id: selected.entry_id, container_id: selected.container_id,
    contributor_id: selected.contributor_id, original_amount: requested.amount,
    original_currency: selected.base_currency, base_amount: requested.amount, note: requested.note,
    payment_method: null, cycle_id: null, is_crypto: false, status: 'confirmed',
    recorded_by: selected.actor_member_id, confirmed_by: selected.actor_member_id, confirmed_at: 'on_approval',
  });
}

function correctionResultMatches(proposal, result) {
  const parsed = correctionStateSchema.safeParse(result);
  if (!parsed.success) return false;
  const { entry_id, recorded_at, ...rest } = parsed.data;
  const plan = correctionPlanSchema.safeParse({ ...rest, confirmed_at: 'on_approval' });
  return plan.success && JSON.stringify(plan.data) === JSON.stringify(proposal.after);
}

module.exports = {
  correctionTargetSchema, correctionDataSchema, correctionSourceSchema, correctionContextSchema,
  correctionPlanSchema, correctionStateSchema, correctionParametersSchema, correctionContextMatches,
  correctionParametersFromArgs, correctionPlan, correctionResultMatches,
  CORRECTION_NOTE_MIN, CORRECTION_NOTE_MAX,
};
