const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, groupCreationTargetSchema, groupTargetSchema, groupMembersTargetSchema,
  createGroupArgumentsSchema, updateGroupArgumentsSchema, addGroupMembersArgumentsSchema,
  groupCreationContextSchema, groupContextSchema, groupMembersContextSchema, groupCreationParameters,
  groupCreationContextMatches, groupUpdateParametersSchema, groupMembersParameters, groupMembersContextMatches,
  groupCreationPlan, groupUpdatePlan, groupMembersPlan, groupCreationResultSchema, groupUpdateResultSchema,
  groupMembersResultSchema, CREATE_GROUP_SUMMARY, UPDATE_GROUP_SUMMARY, ADD_GROUP_MEMBERS_SUMMARY,
  proposalSchema, proposalRecordSchema, groupCreationResultMatches, groupUpdateResultMatches, groupMembersResultMatches,
} = require('../validators/proposal.validator');
const { groupUpdateParameters } = require('../../validators/group.validator');

const TOOLS = Object.freeze({
  create_group: { summary: CREATE_GROUP_SUMMARY, args: createGroupArgumentsSchema, context: groupCreationContextSchema },
  update_group: { summary: UPDATE_GROUP_SUMMARY, args: updateGroupArgumentsSchema, context: groupContextSchema },
  add_group_members: { summary: ADD_GROUP_MEMBERS_SUMMARY, args: addGroupMembersArgumentsSchema, context: groupMembersContextSchema },
});

const definitions = Object.freeze([
  Object.freeze({
    name: 'create_group', tier: 3, minRole: 'admin',
    description: 'Propose creating a new group with the initial members explicitly selected for this message (the selection may be empty). Admin only. Supply only the group name (1-80 characters) and an optional description (up to 300 characters); never supply member IDs. The initial members come only from the current selection and every one must be a valid member of this workspace; an invalid member makes the request fail instead of being skipped. The full approval card lists the exact members. Approval requires an authenticated approve request; chat text never approves. IDs or names in prose, searches, history and receipts cannot choose members. Group names need not be unique. Removing members, deleting groups and adding members to existing groups use other tools.',
    parameterSchema: createGroupArgumentsSchema,
  }),
  Object.freeze({
    name: 'update_group', tier: 3, minRole: 'admin',
    description: 'Propose changing the name and/or description of the group explicitly selected for this message. Admin only. Supply only the fields to change: name (1-80 characters) and/or description (up to 300 characters; empty or null clears it); at least one must differ from the current value. The target group comes only from the current selection and never from IDs or names in prose, searches or history. The approval card shows the current and new values. Approval requires an authenticated approve request; chat text never approves. Membership is unchanged.',
    parameterSchema: updateGroupArgumentsSchema,
  }),
  Object.freeze({
    name: 'add_group_members', tier: 3, minRole: 'admin',
    description: 'Propose adding the members explicitly selected for this message to the group explicitly selected for this message. Admin only. Takes no arguments: both the group and the exact member set (1-25) come only from the current selection. Every selected member must be a valid member of this workspace; an invalid member makes the request fail instead of being skipped or counted as success. Members already in the group are listed and reported as already in the group, not added again, and at least one selected member must be new. The approval card lists each member and whether they are already in the group. Approval requires an authenticated approve request; chat text never approves. Removing members is not supported here.',
    parameterSchema: addGroupMembersArgumentsSchema,
  }),
]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, tool, selection) {
  assertAgentContext(context, 'admin');
  const matches = {
    create_group: groupCreationContextMatches, update_group: () => true, add_group_members: groupMembersContextMatches,
  }[tool];
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role || !matches(selection)) {
    throw new ForbiddenError('Group changes must use the authenticated admin and reviewed selection');
  }
}

async function readSelection(tool, { context, target }) {
  assertAgentContext(context, 'admin');
  const groups = require('../../services/group.service');
  const base = { workspaceId: context.workspace.id, callerId: context.member.id, userId: context.userId };
  let raw;
  if (tool === 'create_group') {
    raw = await groups.getGroupCreationContext({ ...base, memberIds: target.member_ids });
  } else if (tool === 'update_group') {
    raw = await groups.getGroupContext({ ...base, groupId: target.group_id });
  } else {
    raw = await groups.getGroupMembersContext({ ...base, groupId: target.group_id, memberIds: target.member_ids });
  }
  const parsed = TOOLS[tool].context.safeParse(raw);
  if (!parsed.success || (target.group_id !== undefined && parsed.data.group_id !== target.group_id)
      || (target.member_ids !== undefined && tool !== 'update_group'
        && JSON.stringify(parsed.data.members.map((member) => member.id)) !== JSON.stringify(target.member_ids))) {
    throw new AppError('Group information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, tool, parsed.data);
  return parsed.data;
}

const targetSchemas = { create_group: groupCreationTargetSchema, update_group: groupTargetSchema, add_group_members: groupMembersTargetSchema };
async function selectGroupTool(tool, { context, target }) {
  assertAgentContext(context, 'admin');
  const parsed = targetSchemas[tool].safeParse(target);
  if (!parsed.success) throw new ValidationError('Invalid group selection');
  await assertCurrentActor(context);
  return Object.freeze(await readSelection(tool, { context, target: parsed.data }));
}
const selectGroupCreation = ({ context, memberIds }) => selectGroupTool('create_group', { context, target: { member_ids: memberIds } });
const selectGroup = ({ context, groupId }) => selectGroupTool('update_group', { context, target: { group_id: groupId } });
const selectGroupMembers = ({ context, groupId, memberIds }) => selectGroupTool('add_group_members', { context, target: { group_id: groupId, member_ids: memberIds } });

function targetOf(tool, selection) {
  if (tool === 'create_group') return { member_ids: selection.members.map((member) => member.id) };
  if (tool === 'update_group') return { group_id: selection.group_id };
  return { group_id: selection.group_id, member_ids: selection.members.map((member) => member.id) };
}
function parseGroup(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (!TOOLS[parsed.tool]) throw new ValidationError('Invalid group proposal');
  return parsed;
}

async function revalidateSelection({ context, tool, selection }) {
  assertAgentContext(context, 'admin');
  const expected = TOOLS[tool].context.parse(selection);
  assertSelection(context, tool, expected);
  let current;
  try {
    current = await readSelection(tool, { context, target: targetOf(tool, expected) });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Group eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed group or members changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}

function assertRecordFits(proposal, result) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999Z';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    auditIds: Object.fromEntries(['proposed', 'approved', 'executed', 'rejected', 'failed'].map((stage) => [stage, proposal.id])),
    result: { ...result, ...(result.created_at ? { created_at: maxTimestamp } : {}), ...(result.updated_at ? { updated_at: maxTimestamp } : {}) },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('Group details are too large for an approval card.');
  }
}

async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const definition = TOOLS[tool];
  const selected = definition?.context.safeParse(selection);
  if (!definition || !getDefinition(tool) || !selected.success || !definition.args.safeParse(args).success) {
    throw new ValidationError('An explicit group selection and valid details are required');
  }
  assertSelection(context, tool, selected.data);
  let parameters; let after; let placeholder;
  if (tool === 'create_group') {
    parameters = groupCreationParameters(selected.data, args);
    after = groupCreationPlan(selected.data, parameters);
    placeholder = { ...after, group_id: id, created_at: '2026-01-01T00:00:00.000Z' };
  } else if (tool === 'update_group') {
    try { parameters = groupUpdateParameters(selected.data, args); } catch (err) {
      throw new ValidationError('The group already has these values');
    }
    after = groupUpdatePlan(selected.data, parameters);
    placeholder = { ...after, updated_at: '2026-01-01T00:00:00.000Z' };
  } else {
    parameters = groupMembersParameters(selected.data);
    after = groupMembersPlan(selected.data);
    placeholder = { group_id: after.group_id, member_ids: after.member_ids, added_count: after.to_add_count,
      already_in_group_count: after.already_in_group_count };
  }
  await assertCurrentActor(context);
  await revalidateSelection({ context, tool, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 3, summary: definition.summary, parameters,
    before: selected.data, after, expires_at: expiresAt });
  assertRecordFits(proposal, placeholder);
  return proposal;
}

async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  const parsed = parseGroup(proposal);
  await revalidateSelection({ context, tool: parsed.tool, selection: parsed.before });
}

async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseGroup(proposal);
  assertSelection(context, parsed.tool, parsed.before);
  const groups = require('../../services/group.service');
  const common = {
    workspaceId: context.workspace.id, actorMemberId: context.member.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  };
  const indeterminate = () => new AppError('The group change result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  if (parsed.tool === 'create_group') {
    const raw = await groups.createReviewedGroup({ ...common, groupId: parsed.id,
      reviewedCreation: { userId: context.userId, expected: parsed.before },
      name: parsed.parameters.name, description: parsed.parameters.description });
    const group = raw?.group;
    const result = groupCreationResultSchema.safeParse({ ...parsed.after, group_id: group?.id, created_at: group?.created_at });
    if (!result.success || group.id !== parsed.id || group.workspace_id !== context.workspace.id
        || group.name !== parsed.parameters.name || group.description !== parsed.parameters.description
        || JSON.stringify(raw.member_ids) !== JSON.stringify(parsed.parameters.member_ids)
        || !groupCreationResultMatches(parsed, result.data)) throw indeterminate();
    return result.data;
  }
  if (parsed.tool === 'update_group') {
    const raw = await groups.updateReviewedGroup({ ...common, groupId: parsed.parameters.group_id,
      reviewedUpdate: { userId: context.userId, expected: parsed.before },
      changes: { ...(parsed.parameters.name !== undefined ? { name: parsed.parameters.name } : {}),
        ...(parsed.parameters.description !== undefined ? { description: parsed.parameters.description } : {}) } });
    const group = raw?.group;
    const result = groupUpdateResultSchema.safeParse({ group_id: group?.id, changed_fields: parsed.after.changed_fields,
      after: { name: group?.name, description: group?.description }, updated_at: group?.updated_at });
    if (!result.success || group.workspace_id !== context.workspace.id || !groupUpdateResultMatches(parsed, result.data)) {
      throw indeterminate();
    }
    return result.data;
  }
  const raw = await groups.addReviewedGroupMembers({ ...common, groupId: parsed.parameters.group_id,
    reviewedAddition: { userId: context.userId, expected: parsed.before } });
  const result = groupMembersResultSchema.safeParse(raw);
  if (!result.success || !groupMembersResultMatches(parsed, result.data)) throw indeterminate();
  return result.data;
}

const getAuditTarget = (proposal) => ({ targetType: 'group',
  targetId: proposal.tool === 'create_group' ? proposal.id : proposal.parameters.group_id });
const getStatusTarget = (proposal) => ({ group_id: proposal.tool === 'create_group' ? proposal.id : proposal.parameters.group_id });

module.exports = { definitions, getDefinition, selectGroupCreation, selectGroup, selectGroupMembers,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
