const { z } = require('zod');

// revoke_invite removes ONE unused invite link. The invite token/URL is a bearer
// secret and is never selected, shown, stored or returned by this tool. A used
// invite is a record of who joined and is never removed here. The model supplies
// nothing: the target comes only from the client's explicit selection.
const normalizedUuid = z.string().uuid().transform((id) => id.toLowerCase());
const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });

const inviteTargetSchema = z.object({ invite_id: normalizedUuid }).strict();
const inviteRevocationArgumentsSchema = z.object({}).strict();

const inviteRevocationContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  invite_id: uuid, created_by: uuid, created_by_name: z.string().min(1).max(100).nullable(),
  created_at: timestamp, expires_at: timestamp, status: z.enum(['available', 'expired']),
}).strict();

const inviteRevocationPlanSchema = z.object({
  invite_id: uuid, workspace_id: uuid, created_by: uuid, status_before: z.enum(['available', 'expired']),
  revoked: z.literal(true),
}).strict();
const inviteRevocationResultSchema = inviteRevocationPlanSchema;

// ── create_invite ─────────────────────────────────────────────────────────
// Creating an invite keeps the existing seven-day link. The link is a bearer secret:
// it is generated at execution, shown ONLY in the single authenticated approval
// response, and never stored in the proposal record, receipts, history, audits or any
// provider context. The stored result carries only identifiers and the expiry.
const INVITE_VALIDITY_DAYS = 7;
const inviteCreationTargetSchema = z.object({}).strict();
const inviteCreationArgumentsSchema = z.object({}).strict();
const inviteCreationContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'), validity_days: z.literal(INVITE_VALIDITY_DAYS),
}).strict();
const inviteCreationPlanSchema = z.object({
  workspace_id: uuid, created_by: uuid, expires_in_days: z.literal(INVITE_VALIDITY_DAYS), link_shown_once: z.literal(true),
}).strict();
const inviteCreationResultSchema = inviteCreationPlanSchema.extend({ invite_id: uuid, expires_at: timestamp }).strict();
function inviteCreationPlan(selection) {
  const selected = inviteCreationContextSchema.parse(selection);
  return inviteCreationPlanSchema.parse({
    workspace_id: selected.workspace_id, created_by: selected.actor_member_id,
    expires_in_days: INVITE_VALIDITY_DAYS, link_shown_once: true,
  });
}
function inviteCreationResultMatches(proposal, result) {
  const parsed = inviteCreationResultSchema.safeParse(result);
  if (!parsed.success) return false;
  const { invite_id, expires_at, ...rest } = parsed.data;
  return JSON.stringify(inviteCreationPlanSchema.parse(rest)) === JSON.stringify(proposal.after);
}

function inviteRevocationParametersFromSelection(selection) {
  const selected = inviteRevocationContextSchema.parse(selection);
  return inviteTargetSchema.parse({ invite_id: selected.invite_id });
}
function inviteRevocationPlan(selection) {
  const selected = inviteRevocationContextSchema.parse(selection);
  return inviteRevocationPlanSchema.parse({
    invite_id: selected.invite_id, workspace_id: selected.workspace_id, created_by: selected.created_by,
    status_before: selected.status, revoked: true,
  });
}
function inviteRevocationContextMatches(selection) {
  return inviteRevocationContextSchema.safeParse(selection).success;
}
function inviteRevocationResultMatches(proposal, result) {
  const parsed = inviteRevocationResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(proposal.after);
}

module.exports = {
  INVITE_VALIDITY_DAYS, inviteCreationTargetSchema, inviteCreationArgumentsSchema, inviteCreationContextSchema,
  inviteCreationPlanSchema, inviteCreationResultSchema, inviteCreationPlan, inviteCreationResultMatches,
  inviteTargetSchema, inviteRevocationArgumentsSchema, inviteRevocationContextSchema, inviteRevocationPlanSchema,
  inviteRevocationResultSchema, inviteRevocationParametersFromSelection, inviteRevocationPlan,
  inviteRevocationContextMatches, inviteRevocationResultMatches,
};
