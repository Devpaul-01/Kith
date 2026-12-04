const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('./auth.validator');
const { selfLedgerAmountSchema } = require('./ledger.validator');

// record_contribution_for_member lets an ADMIN record a base-currency contribution
// for ANOTHER member (never themselves) of an active event container. Exactly as the
// existing service does, an admin-recorded entry is CONFIRMED immediately; the card
// says so and the tool is Tier 4 (separate typed confirmation). For a proxy member
// the acting admin must be that proxy's manager, and a proxy action record is
// written. This never changes how a self contribution works (that stays pending).
const normalizedUuid = z.string().uuid().transform((id) => id.toLowerCase());
const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const paymentMethod = z.enum(['cash', 'bank_transfer', 'mobile_money', 'other']);

const onBehalfTargetSchema = z.object({
  container_id: normalizedUuid,
  contributor_id: normalizedUuid,
}).strict();

const onBehalfArgumentsSchema = z.object({
  amount: selfLedgerAmountSchema,
  currency: z.enum(SUPPORTED_CURRENCIES),
  payment_method: paymentMethod.optional(),
  note: z.string().trim().min(1).max(500).optional(),
}).strict();

const onBehalfContextSchema = z.object({
  workspace_id: uuid, base_currency: z.enum(SUPPORTED_CURRENCIES),
  container_id: uuid, container_name: z.string().min(1).max(200), container_type: z.literal('event'),
  container_status: z.literal('active'), enable_money: z.literal(true), container_updated_at: timestamp,
  actor_member_id: uuid, member_role: z.literal('admin'),
  contributor_id: uuid, contributor_display_name: z.string().min(1).max(100), contributor_role: z.enum(['member', 'admin']),
  contributor_is_proxy: z.boolean(), proxy_managed_by: uuid.nullable(),
  participant_id: uuid, money_enabled: z.literal(true),
}).strict();

const onBehalfParametersSchema = z.object({
  container_id: uuid, contributor_id: uuid, amount: selfLedgerAmountSchema, currency: z.enum(SUPPORTED_CURRENCIES),
  payment_method: paymentMethod.nullable(), note: z.string().max(500).nullable(),
}).strict();

// The entry approval would create, stated truthfully: confirmed immediately by the admin.
const onBehalfPlanSchema = z.object({
  container_id: uuid, contributor_id: uuid, entry_type: z.literal('contribution'),
  original_amount: selfLedgerAmountSchema, original_currency: z.enum(SUPPORTED_CURRENCIES), base_amount: selfLedgerAmountSchema,
  payment_method: paymentMethod.nullable(), note: z.string().max(500).nullable(), cycle_id: z.null(), is_crypto: z.literal(false),
  status: z.literal('confirmed'), recorded_by: uuid, confirmed_by: uuid, confirmed_at: z.literal('on_approval'),
  proxy_action_recorded: z.boolean(),
}).strict();
const onBehalfResultSchema = onBehalfPlanSchema.extend({
  entry_id: uuid, recorded_at: timestamp, confirmed_at: timestamp,
}).strict();

// Admin rule: another member, workspace base currency, and for a proxy only its manager.
function onBehalfContextMatches(selection) {
  const parsed = onBehalfContextSchema.safeParse(selection);
  if (!parsed.success) return false;
  const value = parsed.data;
  return value.contributor_id !== value.actor_member_id
    && (value.contributor_is_proxy ? value.proxy_managed_by === value.actor_member_id : value.proxy_managed_by === null);
}

function onBehalfParametersFromArgs(selection, args) {
  const selected = onBehalfContextSchema.parse(selection);
  const requested = onBehalfArgumentsSchema.parse(args);
  if (requested.currency !== selected.base_currency) {
    throw new z.ZodError([{ code: 'custom', path: ['currency'], message: 'Only the workspace base currency is supported' }]);
  }
  return onBehalfParametersSchema.parse({
    container_id: selected.container_id, contributor_id: selected.contributor_id, amount: requested.amount,
    currency: requested.currency, payment_method: requested.payment_method ?? null, note: requested.note ?? null,
  });
}

function onBehalfPlan(selection, parameters) {
  const selected = onBehalfContextSchema.parse(selection);
  const requested = onBehalfParametersSchema.parse(parameters);
  return onBehalfPlanSchema.parse({
    container_id: selected.container_id, contributor_id: selected.contributor_id, entry_type: 'contribution',
    original_amount: requested.amount, original_currency: requested.currency, base_amount: requested.amount,
    payment_method: requested.payment_method, note: requested.note, cycle_id: null, is_crypto: false,
    status: 'confirmed', recorded_by: selected.actor_member_id, confirmed_by: selected.actor_member_id,
    confirmed_at: 'on_approval', proxy_action_recorded: selected.contributor_is_proxy,
  });
}

function onBehalfResultMatches(proposal, result) {
  const parsed = onBehalfResultSchema.safeParse(result);
  if (!parsed.success) return false;
  const { entry_id, recorded_at, ...rest } = parsed.data;
  const plan = onBehalfPlanSchema.safeParse({ ...rest, confirmed_at: 'on_approval' });
  return plan.success && JSON.stringify(plan.data) === JSON.stringify(proposal.after);
}

module.exports = {
  onBehalfTargetSchema, onBehalfArgumentsSchema, onBehalfContextSchema, onBehalfParametersSchema, onBehalfPlanSchema,
  onBehalfResultSchema, onBehalfContextMatches, onBehalfParametersFromArgs, onBehalfPlan, onBehalfResultMatches,
};
