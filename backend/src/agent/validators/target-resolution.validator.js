const { z } = require('zod');

const TARGET_TOOL_NAME = 'select_target';
// Write tools that act on one existing record and are otherwise offered only
// when the client sends a matching selected_* field.
const TARGET_PURPOSES = Object.freeze([
  'update_task', 'admin_confirm_task', 'delete_contact', 'add_dispute_note', 'resolve_dispute',
  'raise_dispute', 'add_correction', 'delete_ledger_entry', 'confirm_ledger_entry', 'create_ledger_entry', 'create_task', 'add_participants', 'archive_container', 'update_container', 'update_member', 'reassign_task',
  'delete_container', 'complete_container', 'delete_task', 'override_task_status',
  'delete_member', 'delete_group', 'record_contribution_for_member',
  'bulk_create_tasks', 'update_group', 'mark_notification_read', 'revoke_invite', 'delete_milestone',
  'create_invite', 'create_group', 'add_group_members', 'add_participants_batch',
  'update_participant', 'set_target', 'remove_participant', 'override_cycle', 'delete_proof',
]);
// These need a container and a member, so the model describes each in the user's words.
const COMPOUND_PURPOSES = Object.freeze(['create_task', 'add_participants', 'reassign_task', 'record_contribution_for_member',
  'update_participant', 'set_target', 'remove_participant', 'override_cycle']);
// These name several members at once, separated by commas, and group or container when there is one.
const MEMBER_LIST_PURPOSES = Object.freeze(['create_group', 'add_group_members', 'add_participants_batch']);
const unsupportedText = /[\u0000\uD800-\uDFFF]/u;

// The model supplies only what the user said. It never supplies an ID.
const queryText = z.string().trim().min(2).max(200)
  .refine((value) => !unsupportedText.test(value), 'Query contains unsupported characters');
const selectTargetArgsSchema = z.object({
  purpose: z.enum(TARGET_PURPOSES),
  query: queryText.optional(),
  member_query: z.string().trim().min(2).max(400).refine((value) => !unsupportedText.test(value), 'Query contains unsupported characters').optional(),
}).strict().refine((value) => value.member_query === undefined || COMPOUND_PURPOSES.includes(value.purpose) || MEMBER_LIST_PURPOSES.includes(value.purpose),
  'member_query only applies to purposes that name a member');

const selectTargetDefinition = Object.freeze({
  name: TARGET_TOOL_NAME,
  tier: 0,
  minRole: 'member',
  description: 'Find the record the user wants to act on when the matching write tool is not offered. Set purpose to that write tool\'s name and query to the user\'s own words naming the record (a title, name or description); omit query if they gave no details. For create_task and add_participants, query names the container and member_query names the assignee or member in the user\'s words (omit member_query for an unassigned task). For reassign_task, query names the task and member_query names the new assignee (required). For record_contribution_for_member, query names the container and member_query names the member the contribution is for (required). For update_participant, set_target and remove_participant, query names the container and member_query names the participant (required). For override_cycle, query names the recurring pool and member_query (optional) names the participant for skip_member or adjust_target; omit it for pause_pool. For delete_proof, query describes the contribution (member, amount or note) and the user picks the attachment. For create_group, member_query lists the members to start the group with, separated by commas (omit it for an empty group; query is not used). For add_group_members (query names the group) and add_participants_batch (query names the container), member_query lists the members separated by commas (required). Never put an ID anywhere. The server searches, keeps only records the user may act on, and either selects the single clear match (the write tool is then offered: call it next), shows the user a list to choose from (their reply ends this turn), or reports needs_details, not_found or unavailable (then ask one short clarifying question, or explain missing permission). This tool never changes anything.',
  parameterSchema: selectTargetArgsSchema,
});

// What the client sends back, verbatim, as the named selected_* field.
// Values are IDs, null, a small index (a proof position) or a short ID list (members chosen together).
const SELECTION_LIST_MAX = 25;
const selectionValueSchema = z.union([
  z.string().uuid(), z.null(), z.number().int().min(0).max(99), z.array(z.string().uuid()).max(SELECTION_LIST_MAX),
]);
const selectionPayloadSchema = z.union([z.string().uuid(), z.record(selectionValueSchema)]);
const selectionRequestSchema = z.object({
  purpose: z.enum(TARGET_PURPOSES),
  selected_field: z.string().regex(/^selected_[a-z_]+$/),
  status: z.enum(['ambiguous', 'single_match', 'listing']),
  query: z.string().nullable(),
  candidates: z.array(z.object({
    selection: selectionPayloadSchema,
    title: z.string().min(1).max(200),
    subtitle: z.string().max(300).nullable(),
  }).strict()).min(1).max(5),
  has_more: z.boolean(),
}).strict();

module.exports = {
  TARGET_TOOL_NAME, TARGET_PURPOSES, COMPOUND_PURPOSES, MEMBER_LIST_PURPOSES, selectTargetArgsSchema, selectTargetDefinition, selectionRequestSchema, selectionPayloadSchema,
};
