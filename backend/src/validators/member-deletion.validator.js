const { z } = require('zod');
const { ValidationError } = require('../utils/errors');

// delete_member removes ONE member from the workspace with the ordinary route's SOFT delete only:
//  - deleted_at is set and is_active becomes false; the row, its participations, tasks and ledger entries stay;
//  - there is no force / hard-delete option and no model argument that could select one;
//  - the last active admin can never be removed (and, because the actor is an active admin, the actor can never be
//    the target: removing yourself would end the very session that confirms and audits the action);
//  - the removed member is notified and their cached membership invalidated as best-effort follow-ups after
//    the certified change, and the receipt never claims delivery or confirmed invalidation.
// workspace_members has a BEFORE UPDATE trigger that sets updated_at from the database clock, so updated_at is only
// required to move forward; deleted_at is ours and must match the execution time exactly.
const MEMBER_DELETION_SUMMARY = 'Remove the selected member from the workspace.';
const uuid = z.string().uuid();
const timestamp = z.string().max(35).datetime({ offset: true });
const lowered = uuid.transform((id) => id.toLowerCase());
const count = z.number().int().min(0).max(1000000);
const name = z.string().min(1).max(500);
const role = z.enum(['admin', 'member']);

// The member is the explicit client selection; the model supplies nothing.
const memberDeletionTargetSchema = z.object({ member_id: lowered }).strict();
const memberDeletionArgumentsSchema = z.object({}).strict();
const memberDeletionCallerSchema = z.object({ workspaceId: uuid, memberId: uuid, callerId: uuid, userId: uuid }).strict();

const memberDeletionContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  member: z.object({
    member_id: uuid, display_name: name, role, is_proxy: z.boolean(), is_active: z.boolean(), has_linked_account: z.boolean(),
    updated_at: timestamp,
  }).strict(),
  // Counted by the server at review time; a soft delete leaves all of them exactly as they are.
  effects: z.object({
    other_active_admin_count: count, participation_count: count, open_task_count: count, unsettled_entry_count: count,
    paid_entry_count: count, managed_proxy_count: count,
  }).strict(),
}).strict().superRefine((value, ctx) => {
  if (value.member.member_id === value.actor_member_id) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'The acting admin cannot be removed through the agent' });
  }
  // The last active admin can never be represented as removable.
  if (value.member.role === 'admin' && value.member.is_active && value.effects.other_active_admin_count < 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'The last active admin cannot be removed' });
  }
});
// Raw read row (the service enforces workspace scope and that the member is not yet deleted).
const memberDeletionReadRowSchema = z.object({
  id: uuid, workspace_id: uuid, user_id: uuid.nullable(), display_name: name, role, is_proxy: z.boolean(), is_active: z.boolean(),
  updated_at: timestamp, deleted_at: z.null(),
}).strip();
// What the conditional update returns.
const memberDeletionUpdatedRowSchema = z.object({
  id: uuid, workspace_id: uuid, user_id: uuid.nullable(), role, is_active: z.literal(false), deleted_at: timestamp, updated_at: timestamp,
}).strip();

const memberDeletionParametersSchema = z.object({ member_id: uuid }).strict();

const afterMemberSchema = z.object({
  member_id: uuid, display_name: name, role, is_proxy: z.boolean(), member_record: z.literal('removed'),
  is_active: z.literal(false), deleted_at: z.literal('on_approval'), updated_at: z.literal('on_approval'),
}).strict();
const afterEffectsSchema = z.object({
  deletion: z.literal('soft_delete'), hard_delete: z.literal('not_performed'), workspace_access: z.literal('revoked'),
  other_active_admin_count: count,
  preserved: z.object({
    participation_count: count, open_task_count: count, unsettled_entry_count: count, paid_entry_count: count, managed_proxy_count: count,
    participations: z.literal('preserved'), tasks: z.literal('preserved'), ledger_entries: z.literal('preserved'),
    audit_history: z.literal('preserved'),
  }).strict(),
  notification: z.object({ type: z.literal('member_removed'), recipient_count: z.union([z.literal(0), z.literal(1)]),
    mode: z.literal('best_effort_after_removal') }).strict(),
  membership_cache: z.literal('invalidation_requested'),
}).strict();
const memberDeletionAfterSchema = z.object({ member: afterMemberSchema, effects: afterEffectsSchema }).strict();

const memberDeletionResultSchema = z.object({
  member_id: uuid, is_active: z.literal(false), deleted_at: timestamp, updated_at: timestamp,
  // Invalidation is requested after the certified change; the cache layer cannot confirm it (it fails open).
  membership_cache: z.literal('invalidation_requested'),
}).strict();
const reviewedMemberDeletionSchema = z.object({
  userId: uuid, proposalId: uuid, expected: memberDeletionContextSchema, parameters: memberDeletionParametersSchema,
}).strict();

function memberDeletionParametersFromArgs(contextInput, argsInput) {
  const context = memberDeletionContextSchema.parse(contextInput);
  memberDeletionArgumentsSchema.parse(argsInput);
  return memberDeletionParametersSchema.parse({ member_id: context.member.member_id });
}

/** The exact card: the soft delete, the best-effort follow-ups and everything deliberately preserved. */
function memberDeletionAfter(contextInput, parametersInput) {
  const context = memberDeletionContextSchema.parse(contextInput);
  const parameters = memberDeletionParametersSchema.parse(parametersInput);
  if (parameters.member_id !== context.member.member_id) throw new ValidationError('The parameters do not match the selected member');
  const { member, effects } = context;
  return memberDeletionAfterSchema.parse({
    member: { member_id: member.member_id, display_name: member.display_name, role: member.role, is_proxy: member.is_proxy,
      member_record: 'removed', is_active: false, deleted_at: 'on_approval', updated_at: 'on_approval' },
    effects: {
      deletion: 'soft_delete', hard_delete: 'not_performed', workspace_access: 'revoked',
      other_active_admin_count: effects.other_active_admin_count,
      preserved: { participation_count: effects.participation_count, open_task_count: effects.open_task_count,
        unsettled_entry_count: effects.unsettled_entry_count, paid_entry_count: effects.paid_entry_count,
        managed_proxy_count: effects.managed_proxy_count, participations: 'preserved', tasks: 'preserved',
        ledger_entries: 'preserved', audit_history: 'preserved' },
      notification: { type: 'member_removed', recipient_count: member.has_linked_account ? 1 : 0, mode: 'best_effort_after_removal' },
      membership_cache: 'invalidation_requested',
    },
  });
}

/** A result is certified only when it names the reviewed member. */
function memberDeletionResultMatches(proposal, resultInput) {
  const result = memberDeletionResultSchema.safeParse(resultInput);
  if (!result.success) return false;
  return result.data.member_id === proposal.after.member.member_id && result.data.member_id === proposal.parameters.member_id;
}

module.exports = {
  MEMBER_DELETION_SUMMARY, memberDeletionTargetSchema, memberDeletionArgumentsSchema, memberDeletionCallerSchema,
  memberDeletionContextSchema, memberDeletionReadRowSchema, memberDeletionUpdatedRowSchema, memberDeletionParametersSchema,
  memberDeletionAfterSchema, memberDeletionResultSchema, reviewedMemberDeletionSchema, memberDeletionParametersFromArgs,
  memberDeletionAfter, memberDeletionResultMatches,
};
