const { z } = require('zod');

// Agent-facing group schemas. The ordinary HTTP schemas stay in workspace.validator.js;
// these only add strictness: exact bounded member sets, no unknown keys, and no model
// control over IDs. Limits mirror the HTTP schemas (name 1-80, description 0-300).
const GROUP_MEMBER_LIMIT = 25;
const normalizedUuid = z.string().uuid().transform((id) => id.toLowerCase());
const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });

const uniqueIds = (schema) => schema.refine((ids) => new Set(ids).size === ids.length, 'Duplicate members in selection');
const memberIdList = z.array(normalizedUuid).max(GROUP_MEMBER_LIMIT);

// Client selections (targets).
const groupCreationTargetSchema = z.object({ member_ids: uniqueIds(memberIdList) }).strict();
const groupTargetSchema = z.object({ group_id: normalizedUuid }).strict();
const groupMembersTargetSchema = z.object({
  group_id: normalizedUuid,
  member_ids: uniqueIds(memberIdList.min(1)),
}).strict();

// Model arguments.
const groupNameSchema = z.string().trim().min(1).max(80);
const groupDescriptionSchema = z.string().trim().max(300);
const createGroupArgumentsSchema = z.object({
  name: groupNameSchema, description: groupDescriptionSchema.optional(),
}).strict();
const updateGroupArgumentsSchema = z.object({
  name: groupNameSchema.optional(), description: groupDescriptionSchema.nullable().optional(),
}).strict().refine((value) => value.name !== undefined || value.description !== undefined,
  'Provide a name or a description to change');
const addGroupMembersArgumentsSchema = z.object({}).strict();

// Reviewed context.
const groupMemberSchema = z.object({
  id: uuid, display_name: z.string().min(1).max(100), role: z.enum(['member', 'admin']),
  is_proxy: z.boolean(), is_active: z.boolean(),
}).strict();
const baseContext = {
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
};
const groupCreationContextSchema = z.object({
  ...baseContext, members: z.array(groupMemberSchema).max(GROUP_MEMBER_LIMIT),
}).strict();
const groupSnapshot = {
  ...baseContext, group_id: uuid, name: z.string().min(1).max(80), description: z.string().max(300).nullable(),
  created_by: uuid, created_at: timestamp, updated_at: timestamp, member_count: z.number().int().min(0),
};
const groupContextSchema = z.object(groupSnapshot).strict();
const groupMembersContextSchema = z.object({
  ...groupSnapshot,
  members: z.array(groupMemberSchema.extend({ already_in_group: z.boolean() }).strict()).min(1).max(GROUP_MEMBER_LIMIT),
}).strict();

// ── create_group ──────────────────────────────────────────────────────────
const groupCreationPlanSchema = z.object({
  workspace_id: uuid, name: z.string().min(1).max(80), description: z.string().max(300).nullable(),
  created_by: uuid, member_ids: z.array(uuid).max(GROUP_MEMBER_LIMIT), initial_member_count: z.number().int().min(0).max(GROUP_MEMBER_LIMIT),
}).strict();
const groupCreationResultSchema = groupCreationPlanSchema.extend({ group_id: uuid, created_at: timestamp }).strict();

function groupCreationParameters(selection, args) {
  const selected = groupCreationContextSchema.parse(selection);
  const requested = createGroupArgumentsSchema.parse(args);
  return z.object({ name: groupNameSchema, description: groupDescriptionSchema.nullable(), member_ids: z.array(uuid) }).strict().parse({
    name: requested.name, description: requested.description ? requested.description : null,
    member_ids: selected.members.map((member) => member.id),
  });
}
function groupCreationPlan(selection, parameters) {
  const selected = groupCreationContextSchema.parse(selection);
  return groupCreationPlanSchema.parse({
    workspace_id: selected.workspace_id, name: parameters.name, description: parameters.description,
    created_by: selected.actor_member_id, member_ids: parameters.member_ids, initial_member_count: parameters.member_ids.length,
  });
}
function groupCreationContextMatches(selection) {
  const parsed = groupCreationContextSchema.safeParse(selection);
  return parsed.success && new Set(parsed.data.members.map((member) => member.id)).size === parsed.data.members.length;
}
function groupCreationResultMatches(proposal, result) {
  const parsed = groupCreationResultSchema.safeParse(result);
  if (!parsed.success) return false;
  const { group_id, created_at, ...rest } = parsed.data;
  return JSON.stringify(groupCreationPlanSchema.parse(rest)) === JSON.stringify(proposal.after);
}

// ── update_group ──────────────────────────────────────────────────────────
const groupFieldsSchema = z.object({ name: z.string().min(1).max(80), description: z.string().max(300).nullable() }).strict();
const groupUpdateParametersSchema = z.object({
  group_id: uuid, name: groupNameSchema.optional(), description: groupDescriptionSchema.nullable().optional(),
}).strict();
const groupUpdatePlanSchema = z.object({
  group_id: uuid, changed_fields: z.array(z.enum(['name', 'description'])).min(1).max(2), after: groupFieldsSchema,
}).strict();
const groupUpdateResultSchema = groupUpdatePlanSchema.extend({ updated_at: timestamp }).strict();

function normalizedDescription(value) { return value === undefined ? undefined : (value === '' ? null : value); }
function groupUpdateParameters(selection, args) {
  const selected = groupContextSchema.parse(selection);
  const requested = updateGroupArgumentsSchema.parse(args);
  const parameters = { group_id: selected.group_id };
  if (requested.name !== undefined && requested.name !== selected.name) parameters.name = requested.name;
  const description = normalizedDescription(requested.description);
  if (description !== undefined && description !== selected.description) parameters.description = description;
  if (parameters.name === undefined && parameters.description === undefined) {
    throw new z.ZodError([{ code: 'custom', path: [], message: 'The group already has these values' }]);
  }
  return groupUpdateParametersSchema.parse(parameters);
}
function groupUpdatePlan(selection, parameters) {
  const selected = groupContextSchema.parse(selection);
  const changed = ['name', 'description'].filter((field) => parameters[field] !== undefined);
  return groupUpdatePlanSchema.parse({
    group_id: selected.group_id, changed_fields: changed,
    after: { name: parameters.name ?? selected.name,
      description: parameters.description !== undefined ? parameters.description : selected.description },
  });
}
function groupUpdateResultMatches(proposal, result) {
  const parsed = groupUpdateResultSchema.safeParse(result);
  if (!parsed.success) return false;
  const { updated_at, ...rest } = parsed.data;
  return JSON.stringify(groupUpdatePlanSchema.parse(rest)) === JSON.stringify(proposal.after);
}

// ── add_group_members ─────────────────────────────────────────────────────
const groupMembersPlanSchema = z.object({
  group_id: uuid, member_ids: z.array(uuid).min(1).max(GROUP_MEMBER_LIMIT),
  to_add_count: z.number().int().min(0).max(GROUP_MEMBER_LIMIT),
  already_in_group_count: z.number().int().min(0).max(GROUP_MEMBER_LIMIT),
}).strict();
// A concurrent writer may add one of the selected members first, so the partition
// between added and already-in-group may legitimately differ from the plan; the
// selected set and its total may not.
const groupMembersResultSchema = z.object({
  group_id: uuid, member_ids: z.array(uuid).min(1).max(GROUP_MEMBER_LIMIT),
  added_count: z.number().int().min(0).max(GROUP_MEMBER_LIMIT),
  already_in_group_count: z.number().int().min(0).max(GROUP_MEMBER_LIMIT),
}).strict();

function groupMembersParameters(selection) {
  const selected = groupMembersContextSchema.parse(selection);
  return { group_id: selected.group_id, member_ids: selected.members.map((member) => member.id) };
}
function groupMembersContextMatches(selection) {
  const parsed = groupMembersContextSchema.safeParse(selection);
  if (!parsed.success) return false;
  const ids = parsed.data.members.map((member) => member.id);
  return new Set(ids).size === ids.length && parsed.data.members.some((member) => !member.already_in_group);
}
function groupMembersPlan(selection) {
  const selected = groupMembersContextSchema.parse(selection);
  const already = selected.members.filter((member) => member.already_in_group).length;
  return groupMembersPlanSchema.parse({
    group_id: selected.group_id, member_ids: selected.members.map((member) => member.id),
    to_add_count: selected.members.length - already, already_in_group_count: already,
  });
}
function groupMembersResultMatches(proposal, result) {
  const parsed = groupMembersResultSchema.safeParse(result);
  return parsed.success && parsed.data.group_id === proposal.after.group_id
    && JSON.stringify(parsed.data.member_ids) === JSON.stringify(proposal.after.member_ids)
    && parsed.data.added_count + parsed.data.already_in_group_count === proposal.after.member_ids.length;
}

// ── delete_group ──────────────────────────────────────────────────────────
// Deleting a group removes the group and its membership rows (database cascade).
// Member accounts, containers and participants are untouched. The membership count
// is the count at review: a member added a moment later is removed with the group.
const groupDeletionPlanSchema = z.object({
  group_id: uuid, workspace_id: uuid, name: z.string().min(1).max(80), memberships_at_review: z.number().int().min(0),
  deleted: z.literal(true),
}).strict();
const groupDeletionResultSchema = groupDeletionPlanSchema;
function groupDeletionPlan(selection) {
  const selected = groupContextSchema.parse(selection);
  return groupDeletionPlanSchema.parse({
    group_id: selected.group_id, workspace_id: selected.workspace_id, name: selected.name,
    memberships_at_review: selected.member_count, deleted: true,
  });
}
function groupDeletionParametersFromSelection(selection) {
  return groupTargetSchema.parse({ group_id: groupContextSchema.parse(selection).group_id });
}
function groupDeletionResultMatches(proposal, result) {
  const parsed = groupDeletionResultSchema.safeParse(result);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(proposal.after);
}

module.exports = {
  groupDeletionPlanSchema, groupDeletionResultSchema, groupDeletionPlan, groupDeletionParametersFromSelection,
  groupDeletionResultMatches,
  GROUP_MEMBER_LIMIT, groupCreationTargetSchema, groupTargetSchema, groupMembersTargetSchema,
  createGroupArgumentsSchema, updateGroupArgumentsSchema, addGroupMembersArgumentsSchema,
  groupMemberSchema, groupCreationContextSchema, groupContextSchema, groupMembersContextSchema,
  groupCreationPlanSchema, groupCreationResultSchema, groupCreationParameters, groupCreationPlan,
  groupCreationContextMatches, groupCreationResultMatches,
  groupUpdateParametersSchema, groupUpdatePlanSchema, groupUpdateResultSchema, groupUpdateParameters,
  groupUpdatePlan, groupUpdateResultMatches,
  groupMembersPlanSchema, groupMembersResultSchema, groupMembersParameters, groupMembersContextMatches,
  groupMembersPlan, groupMembersResultMatches,
};
