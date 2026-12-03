const { z } = require('zod');
const { updateMemberSchema } = require('./workspace.validator');
const { ValidationError } = require('../utils/errors');

// Agent-specific allowlist: member metadata only. Role, active state, proxy
// status, proxy manager, account link and optimistic-lock tokens are never
// model-controlled; the admin route's raw allowlist is deliberately not reused.
const fields = updateMemberSchema.shape;
const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();
const unsupportedText = /[\u0000\uD800-\uDFFF]/u;
const supportedText = (field) => field.refine((value) => !unsupportedText.test(value), 'Text contains unsupported characters');
const clearableText = (field) => supportedText(field.trim()).transform((value) => value || null).nullable();

const memberUpdateFieldShape = {
  display_name: supportedText(fields.display_name.unwrap().trim().min(2)),
  relationship_to_head: clearableText(fields.relationship_to_head.unwrap().unwrap()),
  relationship_category: fields.relationship_category.unwrap(),
  date_of_birth: fields.date_of_birth.unwrap().unwrap().nullable(),
  admin_notes: clearableText(fields.admin_notes.unwrap().unwrap()),
};
// Field order is the canonical order of parameters, changes, results and audit rows.
const MEMBER_UPDATE_FIELDS = Object.freeze(Object.keys(memberUpdateFieldShape));

const optionalFields = Object.fromEntries(Object.entries(memberUpdateFieldShape).map(([key, field]) => [key, field.optional()]));
const atLeastOne = (value) => MEMBER_UPDATE_FIELDS.some((key) => value[key] !== undefined);
const AT_LEAST_ONE_MESSAGE = 'At least one member field to change is required';

const memberUpdateArgumentsSchema = z.object(optionalFields).strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const memberUpdateTargetSchema = z.object({ member_id: uuid.transform((id) => id.toLowerCase()) }).strict();
const memberUpdateParametersSchema = z.object({ member_id: uuid, ...optionalFields }).strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const memberUpdateChangesSchema = z.object(optionalFields).strict().refine(atLeastOne, AT_LEAST_ONE_MESSAGE);
const memberUpdateCallerSchema = z.object({ workspaceId: uuid, memberId: uuid, callerId: uuid, userId: uuid }).strict();

// The snapshot is read-only context for the card plus the exact values being replaced.
// Stored values may predate today's input limits, so only structure is enforced here.
const nullableText = (max) => z.string().max(max).nullable();
const memberSnapshotShape = {
  member_id: uuid, display_name: z.string().min(1).max(500), relationship_to_head: nullableText(2000),
  relationship_category: memberUpdateFieldShape.relationship_category, date_of_birth: memberUpdateFieldShape.date_of_birth,
  admin_notes: nullableText(10000), role: z.enum(['admin', 'member']), is_proxy: z.boolean(),
  has_linked_account: z.boolean(), updated_at: timestamp,
};
const updatableMemberSchema = z.object(memberSnapshotShape).strict();
const memberUpdateContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'), member: updatableMemberSchema,
}).strict();
const memberUpdateReadRowSchema = z.object({
  id: uuid, workspace_id: uuid, user_id: uuid.nullable(), display_name: memberSnapshotShape.display_name,
  relationship_to_head: memberSnapshotShape.relationship_to_head,
  // Legacy rows may predate the column default; the context reports them as 'other'.
  relationship_category: memberUpdateFieldShape.relationship_category.nullable(),
  date_of_birth: memberSnapshotShape.date_of_birth, admin_notes: memberSnapshotShape.admin_notes,
  role: memberSnapshotShape.role, is_proxy: z.boolean(), is_active: z.literal(true), updated_at: timestamp, deleted_at: z.null(),
}).strip();
const memberUpdateAfterSchema = z.object({
  member_id: uuid, changes: memberUpdateChangesSchema, updated_at: z.literal('on_approval'),
}).strict();
const memberUpdateResultSchema = z.object({
  member_id: uuid, changes: memberUpdateChangesSchema, updated_at: timestamp,
}).strict();
const memberUpdateRowSchema = z.object({ id: uuid, is_active: z.literal(true), updated_at: timestamp }).passthrough();
const MEMBER_UPDATE_SUMMARY = 'Update the selected member.';

/**
 * Time-independent rules for a reviewed change set; returns the exact stored
 * changes in canonical order or throws ValidationError. Stored proposal records
 * re-run it, so it must not read the clock.
 */
function memberUpdateChanges(selection, requestedFields) {
  const { member: current } = memberUpdateContextSchema.parse(selection);
  const requested = memberUpdateParametersSchema.parse({ member_id: current.member_id, ...requestedFields });
  const changes = {};
  for (const field of MEMBER_UPDATE_FIELDS) {
    if (requested[field] === undefined) continue;
    if (requested[field] === current[field]) throw new ValidationError(`${field} already has that value`);
    changes[field] = requested[field];
  }
  return memberUpdateChangesSchema.parse(changes);
}

function memberUpdateParametersFromArgs(selection, args) {
  const selected = memberUpdateContextSchema.parse(selection);
  const requested = memberUpdateArgumentsSchema.parse(args);
  const ordered = Object.fromEntries(MEMBER_UPDATE_FIELDS.filter((field) => requested[field] !== undefined)
    .map((field) => [field, requested[field]]));
  memberUpdateChanges(selected, ordered); // fail early on any business-rule violation
  return memberUpdateParametersSchema.parse({ member_id: selected.member.member_id, ...ordered });
}

function memberUpdateAfter(selection, parameters) {
  const selected = memberUpdateContextSchema.parse(selection);
  const { member_id: memberId, ...requested } = memberUpdateParametersSchema.parse(parameters);
  return memberUpdateAfterSchema.parse({ member_id: memberId, changes: memberUpdateChanges(selected, requested), updated_at: 'on_approval' });
}

function memberUpdateResultMatches(proposal, result) {
  const parsed = memberUpdateResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(memberUpdateAfterSchema.parse({ ...parsed.data, updated_at: 'on_approval' }))
    === JSON.stringify(proposal.after);
}

module.exports = {
  MEMBER_UPDATE_FIELDS, MEMBER_UPDATE_SUMMARY, memberUpdateArgumentsSchema, memberUpdateTargetSchema,
  memberUpdateParametersSchema, memberUpdateChangesSchema, memberUpdateCallerSchema, updatableMemberSchema,
  memberUpdateContextSchema, memberUpdateReadRowSchema, memberUpdateAfterSchema, memberUpdateResultSchema,
  memberUpdateRowSchema, memberUpdateChanges, memberUpdateParametersFromArgs, memberUpdateAfter, memberUpdateResultMatches,
};
