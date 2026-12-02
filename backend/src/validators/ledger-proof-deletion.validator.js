const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('./auth.validator');
const { selfLedgerAmountSchema, ENTRY_PROOF_LIMIT } = require('./ledger.validator');

// delete_proof removes the metadata record of ONE attached proof from one
// contribution. It never uploads, finalizes or replaces a file and never touches
// stored files or the entry's amounts and status. The exact selected attachment is
// bound by index, by its path-free metadata and by SHA-256 digests of the stored
// proofs before and after, so a changed attachment list makes the card stale.
const normalizedUuid = z.string().uuid().transform((id) => id.toLowerCase());
const uuid = z.string().uuid();
const digest = z.string().regex(/^[0-9a-f]{64}$/);

const proofDeletionTargetSchema = z.object({
  container_id: normalizedUuid,
  entry_id: normalizedUuid,
  proof_index: z.number().int().min(0).max(ENTRY_PROOF_LIMIT - 1),
}).strict();

const proofDeletionArgumentsSchema = z.object({}).strict();

const proofMetadataSchema = z.object({
  name: z.string().min(1).max(255),
  size: z.number().int().min(0),
  mime_type: z.string().min(1).max(100),
  uploaded_by: uuid,
  uploaded_at: z.string().datetime({ offset: true }),
}).strict();

// Owners may remove proofs only while the entry is unconfirmed; an admin may also
// remove them from a confirmed entry (proofs are exempt from the ledger lock).
// Disputed and resolved entries are evidence of a dispute and are never touched.
const proofDeletionContextSchema = z.object({
  entry_id: uuid, workspace_id: uuid, container_id: uuid, contributor_id: uuid,
  entry_type: z.literal('contribution'),
  original_amount: selfLedgerAmountSchema, original_currency: z.enum(SUPPORTED_CURRENCIES),
  base_amount: selfLedgerAmountSchema,
  payment_method: z.enum(['cash', 'bank_transfer', 'mobile_money', 'other']).nullable(),
  note: z.string().max(500).nullable(), cycle_id: uuid.nullable(), is_crypto: z.literal(false),
  status: z.enum(['pending', 'proof_uploaded', 'confirmed']), corrects_entry_id: z.null(),
  recorded_by: uuid, recorded_at: z.string().datetime({ offset: true }),
  confirmed_at: z.string().datetime({ offset: true }).nullable(), confirmed_by: uuid.nullable(),
  proofs: z.array(proofMetadataSchema).min(1).max(ENTRY_PROOF_LIMIT), proofs_digest: digest,
  proof_index: z.number().int().min(0).max(ENTRY_PROOF_LIMIT - 1), proof: proofMetadataSchema,
  remaining_proofs_digest: digest,
  base_currency: z.enum(SUPPORTED_CURRENCIES), container_name: z.string().min(1).max(200),
  container_type: z.enum(['event', 'recurring']), container_status: z.literal('active'), enable_money: z.literal(true),
  container_updated_at: z.string().datetime({ offset: true }),
  actor_member_id: uuid, member_role: z.enum(['member', 'admin']), contributor_display_name: z.string().min(1).max(100),
}).strict();

// What approval does: remove exactly the reviewed proof record, nothing else.
const proofDeletionPlanSchema = z.object({
  entry_id: uuid, container_id: uuid, contributor_id: uuid, status: z.enum(['pending', 'proof_uploaded', 'confirmed']),
  removed_proof_index: z.number().int().min(0).max(ENTRY_PROOF_LIMIT - 1), removed_proof: proofMetadataSchema,
  proofs_before_digest: digest, proofs_remaining: z.number().int().min(0).max(ENTRY_PROOF_LIMIT - 1),
  proofs_remaining_digest: digest, entry_status_unchanged: z.literal(true),
}).strict();
const proofDeletionResultSchema = proofDeletionPlanSchema;

function proofDeletionContextMatches(selection) {
  const parsed = proofDeletionContextSchema.safeParse(selection);
  if (!parsed.success) return false;
  const value = parsed.data;
  const confirmed = value.status === 'confirmed';
  return value.original_currency === value.base_currency
    && value.original_amount === value.base_amount
    && value.proof_index < value.proofs.length
    && JSON.stringify(value.proofs[value.proof_index]) === JSON.stringify(value.proof)
    && (confirmed ? value.confirmed_at !== null && value.confirmed_by !== null
      : value.confirmed_at === null && value.confirmed_by === null)
    && (value.member_role === 'admin' || (!confirmed && value.contributor_id === value.actor_member_id));
}

function proofDeletionParametersFromSelection(selection) {
  const selected = proofDeletionContextSchema.parse(selection);
  return proofDeletionTargetSchema.parse({
    container_id: selected.container_id, entry_id: selected.entry_id, proof_index: selected.proof_index,
  });
}

function proofDeletionPlan(selection) {
  const selected = proofDeletionContextSchema.parse(selection);
  return proofDeletionPlanSchema.parse({
    entry_id: selected.entry_id, container_id: selected.container_id, contributor_id: selected.contributor_id,
    status: selected.status, removed_proof_index: selected.proof_index, removed_proof: selected.proof,
    proofs_before_digest: selected.proofs_digest, proofs_remaining: selected.proofs.length - 1,
    proofs_remaining_digest: selected.remaining_proofs_digest, entry_status_unchanged: true,
  });
}

function proofDeletionResultMatches(proposal, result) {
  const parsed = proofDeletionResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(proposal.after);
}

module.exports = {
  proofDeletionTargetSchema, proofDeletionArgumentsSchema, proofDeletionContextSchema, proofDeletionPlanSchema,
  proofDeletionResultSchema, proofDeletionContextMatches, proofDeletionParametersFromSelection, proofDeletionPlan,
  proofDeletionResultMatches,
};
