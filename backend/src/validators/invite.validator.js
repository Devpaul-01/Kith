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
  inviteTargetSchema, inviteRevocationArgumentsSchema, inviteRevocationContextSchema, inviteRevocationPlanSchema,
  inviteRevocationResultSchema, inviteRevocationParametersFromSelection, inviteRevocationPlan,
  inviteRevocationContextMatches, inviteRevocationResultMatches,
};
