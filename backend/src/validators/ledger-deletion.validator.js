const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('./auth.validator');
const { entryConfirmationExtendedSnapshotSchema, ENTRY_PROOF_LIMIT } = require('./ledger.validator');

// delete_ledger_entry hard-deletes ONE unconfirmed (pending / proof_uploaded)
// base-currency contribution together with its attached proof records. Confirmed,
// disputed and resolved entries are immutable ledger records (database triggers)
// and are never deletable here. The model supplies nothing: the target comes only
// from the client's explicit selection.
const normalizedUuid = z.string().uuid().transform((id) => id.toLowerCase());
const uuid = z.string().uuid();

const deletionTargetSchema = z.object({
  container_id: normalizedUuid,
  entry_id: normalizedUuid,
}).strict();

const deletionArgumentsSchema = z.object({}).strict();

// The reviewed entry (path-free proof projection plus a digest of the exact
// stored proofs), the container and the acting member.
const deletionContextSchema = entryConfirmationExtendedSnapshotSchema.extend({
  base_currency: z.enum(SUPPORTED_CURRENCIES),
  container_name: z.string().min(1).max(200),
  container_type: z.enum(['event', 'recurring']),
  container_status: z.literal('active'),
  enable_money: z.literal(true),
  container_updated_at: z.string().datetime({ offset: true }),
  actor_member_id: uuid,
  member_role: z.enum(['member', 'admin']),
  contributor_display_name: z.string().min(1).max(100),
}).strict();

// What approval removes, stated as counts that come from the reviewed records.
const deletionPlanSchema = z.object({
  entry_id: uuid,
  container_id: uuid,
  contributor_id: uuid,
  proofs_digest: z.string().regex(/^[0-9a-f]{64}$/),
  deleted: z.literal(true),
  effects: z.object({
    ledger_entries_deleted: z.literal(1),
    proof_records_deleted: z.number().int().min(0).max(ENTRY_PROOF_LIMIT),
  }).strict(),
}).strict();
const deletionResultSchema = deletionPlanSchema;

// Owners may delete their own entry; admins may delete any eligible entry.
function deletionContextMatches(selection) {
  const parsed = deletionContextSchema.safeParse(selection);
  if (!parsed.success) return false;
  const value = parsed.data;
  return value.original_currency === value.base_currency
    && value.original_amount === value.base_amount
    && (value.member_role === 'admin' || value.contributor_id === value.actor_member_id);
}

function deletionParametersFromSelection(selection) {
  const selected = deletionContextSchema.parse(selection);
  return deletionTargetSchema.parse({ container_id: selected.container_id, entry_id: selected.entry_id });
}

function deletionPlan(selection) {
  const selected = deletionContextSchema.parse(selection);
  return deletionPlanSchema.parse({
    entry_id: selected.entry_id, container_id: selected.container_id, contributor_id: selected.contributor_id,
    proofs_digest: selected.proofs_digest, deleted: true,
    effects: { ledger_entries_deleted: 1, proof_records_deleted: selected.proofs.length },
  });
}

function deletionResultMatches(proposal, result) {
  const parsed = deletionResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(proposal.after);
}

module.exports = {
  deletionTargetSchema, deletionArgumentsSchema, deletionContextSchema, deletionPlanSchema,
  deletionResultSchema, deletionContextMatches, deletionParametersFromSelection, deletionPlan, deletionResultMatches,
};
