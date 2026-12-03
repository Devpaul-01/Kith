// src/services/group.service.js
//
// Preserves HTTP response shapes and the batch-validate-then-batch-upsert
// pattern. Opt-in paginated reads avoid unbounded membership joins.

const { supabaseAdmin } = require('../config/supabase');
const { z } = require('zod');
const { AppError, NotFoundError, ForbiddenError, ValidationError, BusinessRuleError, ConflictError } = require('../utils/errors');
const audit = require('./audit.service');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const logger = require('../utils/logger');
const { containsPattern } = require('../utils/ilike');
const {
  groupCreationContextSchema, groupContextSchema, groupMembersContextSchema, groupMemberSchema,
  createGroupArgumentsSchema, updateGroupArgumentsSchema, GROUP_MEMBER_LIMIT,
} = require('../validators/group.validator');

const GROUP_COLUMNS = 'id, name, description, created_at, updated_at';

async function listGroups({ workspaceId, search, pagination }) {
  let query = supabaseAdmin
    .from('groups')
    .select(pagination ? GROUP_COLUMNS : `
      id, 
      name, 
      description, 
      created_at,
      group_members!group_members_group_id_fkey (
        id,
        workspace_members!group_members_workspace_member_id_fkey (
          id,
          display_name,
          role,
          is_proxy
        )
      )
    `, pagination ? { count: 'exact' } : undefined)
    .eq('workspace_id', workspaceId)
    .order('name', { ascending: true });

  if (search) query = query.ilike('name', containsPattern(search));
  if (pagination) {
    query = query.order('id', { ascending: true })
      .range(pagination.offset, pagination.offset + pagination.perPage - 1);
  }
  const { data: groups, error, count } = await query;
  if (error || (pagination && (!Array.isArray(groups) || !Number.isSafeInteger(count) || count < 0))) {
    throw new AppError('Groups are unavailable. Please try again.', 503, 'GROUPS_UNAVAILABLE');
  }
  // Agent pages contain metadata only. Embedded membership arrays may be
  // truncated by PostgREST and cannot supply a reliable membership count.
  if (pagination) return { groups, count };

  return (groups || []).map((g) => ({
    ...g,
    member_count: (g.group_members || []).length,
    members: (g.group_members || []).map((gm) => gm.workspace_members),
    group_members: undefined,
  }));
}

async function createGroup({ workspaceId, name, description, memberIds = [], actorMemberId, actorCtx }) {
  const { data: group, error } = await supabaseAdmin
    .from('groups')
    .insert({ workspace_id: workspaceId, name, description: description || null, created_by: actorMemberId })
    .select()
    .single();

  if (error) throw new Error(error.message);

  if (memberIds.length) {
    const { data: validMembers } = await supabaseAdmin
      .from('workspace_members')
      .select('id')
      .eq('workspace_id', workspaceId)
      .in('id', memberIds)
      .is('deleted_at', null);

    const validMemberIds = new Set((validMembers || []).map((m) => m.id));
    const rows = memberIds
      .filter((id) => validMemberIds.has(id))
      .map((id) => ({ group_id: group.id, workspace_member_id: id, added_by: actorMemberId }));

    if (rows.length) {
      const { error: gmErr } = await supabaseAdmin
        .from('group_members')
        .upsert(rows, { onConflict: 'group_id,workspace_member_id', ignoreDuplicates: true });
      if (gmErr) {
        logger.error('Failed to add initial members to new group', { groupId: group.id, error: gmErr.message });
      }
    }
  }

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_CREATED, targetType: 'group', targetId: group.id, metadata: { name: group.name, initial_member_count: memberIds.length } });

  return group;
}

async function getGroup({ workspaceId, groupId, pagination }) {
  const { data: group, error } = await supabaseAdmin
    .from('groups')
    .select(pagination ? GROUP_COLUMNS : `
      *,
      group_members!group_members_group_id_fkey (
        id,
        added_at,
        added_by,
        workspace_members!group_members_workspace_member_id_fkey (
          id,
          display_name,
          role,
          is_proxy,
          relationship_to_head,
          relationship_category
        )
      )
    `)
    .eq('id', groupId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error) throw new AppError('Groups are unavailable. Please try again.', 503, 'GROUPS_UNAVAILABLE');
  if (!group) throw new NotFoundError('Group not found');

  if (pagination) {
    const { data, error: membersError, count } = await supabaseAdmin
      .from('group_members')
      .select(`
        id, added_at,
        groups!group_members_group_id_fkey!inner(id),
        workspace_members!group_members_workspace_member_id_fkey!inner(
          id, display_name, role, is_proxy, is_active, relationship_to_head, relationship_category
        )
      `, { count: 'exact' })
      .eq('group_id', groupId)
      .eq('groups.workspace_id', workspaceId)
      .eq('workspace_members.workspace_id', workspaceId)
      .is('workspace_members.deleted_at', null)
      .order('added_at', { ascending: true })
      .order('id', { ascending: true })
      .range(pagination.offset, pagination.offset + pagination.perPage - 1);

    if (membersError || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) {
      throw new AppError('Group members are unavailable. Please try again.', 503, 'GROUPS_UNAVAILABLE');
    }
    return { group, members: data.map((row) => ({ ...row.workspace_members, added_at: row.added_at })), count };
  }

  const members = (group.group_members || []).map(gm => ({
    ...gm.workspace_members,
    added_at: gm.added_at,
    added_by: gm.added_by
  }));

  return {
    group: {
      id: group.id,
      name: group.name,
      description: group.description,
      workspace_id: group.workspace_id,
      created_by: group.created_by,
      created_at: group.created_at,
      updated_at: group.updated_at
    },
    members
  };
}

async function updateGroup({ workspaceId, groupId, data, actorCtx }) {
  const updates = {};
  if (data.name        !== undefined) updates.name        = data.name;
  if (data.description !== undefined) updates.description = data.description;

  if (!Object.keys(updates).length) {
    const { data: g } = await supabaseAdmin.from('groups').select('*').eq('id', groupId).single();
    return g;
  }

  updates.updated_at = new Date().toISOString();

  const { data: group, error } = await supabaseAdmin
    .from('groups').update(updates).eq('id', groupId).eq('workspace_id', workspaceId).select().maybeSingle();

  if (error) throw new Error(error.message);
  if (!group) throw new NotFoundError('Group not found');

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_UPDATED, targetType: 'group', targetId: groupId, metadata: { fields: Object.keys(updates).filter((k) => k !== 'updated_at') } });

  return group;
}

async function addGroupMembers({ workspaceId, groupId, memberIds, actorMemberId, actorCtx }) {
  const { data: groupCheck } = await supabaseAdmin.from('groups').select('id').eq('id', groupId).eq('workspace_id', workspaceId).maybeSingle();
  if (!groupCheck) throw new NotFoundError('Group not found');

  const { data: validMembers } = await supabaseAdmin
    .from('workspace_members')
    .select('id')
    .eq('workspace_id', workspaceId)
    .in('id', memberIds)
    .is('deleted_at', null);

  const validMemberIds = new Set((validMembers || []).map((m) => m.id));
  const validIds        = memberIds.filter((id) => validMemberIds.has(id));
  const skippedInvalid   = memberIds.length - validIds.length;

  let added = 0, alreadyInGroup = 0;

  if (validIds.length) {
    const rows = validIds.map((id) => ({ group_id: groupId, workspace_member_id: id, added_by: actorMemberId }));

    const { data: inserted, error } = await supabaseAdmin
      .from('group_members')
      .upsert(rows, { ignoreDuplicates: true, onConflict: 'group_id,workspace_member_id' })
      .select('id');

    if (error) throw new Error(error.message);

    added          = (inserted || []).length;
    alreadyInGroup = validIds.length - added;
  }

  if (added > 0) {
    await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_MEMBERS_ADDED, targetType: 'group', targetId: groupId, metadata: { added_count: added } });
  }

  // Preserves the original response contract: `already_in_group` covers
  // any member_id that wasn't newly added, whether because it was
  // invalid or because it was already in the group.
  return { added_count: added, already_in_group: alreadyInGroup + skippedInvalid };
}

async function removeGroupMember({ groupId, memberId, actorCtx }) {
  const { error, count } = await supabaseAdmin
    .from('group_members')
    .delete({ count: 'exact' })
    .eq('group_id', groupId)
    .eq('workspace_member_id', memberId);

  if (error) throw new Error(error.message);
  if (count > 0) {
    await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_MEMBER_REMOVED, targetType: 'group', targetId: groupId, metadata: { workspace_member_id: memberId } });
  }
}

async function deleteGroup({ workspaceId, groupId, actorCtx }) {
  const { data, error } = await supabaseAdmin.from('groups').delete().eq('id', groupId).eq('workspace_id', workspaceId).select('id').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Group not found');

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_DELETED, targetType: 'group', targetId: groupId });
}

// ── Agent group tools (reviewed, admin-only) ──────────────────────────────
// The ordinary HTTP functions above are unchanged. These reviewed variants differ
// on purpose: invalid selected members are REJECTED rather than counted as success,
// the member set is exact and bounded, and every write verifies what it stored.
const GROUP_ROW_COLUMNS = 'id, workspace_id, name, description, created_by, created_at, updated_at';
const groupUnavailable = () => new AppError('Groups are unavailable. Please try again.', 503, 'GROUPS_UNAVAILABLE');
const groupIndeterminate = () => new AppError('The group change could not be verified.', 503, 'GROUP_CHANGE_INDETERMINATE');
const uuidSchema = z.string().uuid();
const callerSchema = z.object({ workspaceId: uuidSchema, callerId: uuidSchema, userId: uuidSchema }).strict();
const groupRowSchema = z.object({
  id: uuidSchema, workspace_id: uuidSchema, name: z.string().min(1).max(80), description: z.string().max(300).nullable(),
  created_by: uuidSchema, created_at: z.string().datetime({ offset: true }), updated_at: z.string().datetime({ offset: true }),
}).strip();
const memberRowSchema = z.object({
  id: uuidSchema, workspace_id: uuidSchema, display_name: z.string().min(1).max(100), role: z.enum(['member', 'admin']),
  is_proxy: z.boolean(), is_active: z.boolean(),
}).strip();
const actorRowSchema = z.object({
  id: uuidSchema, workspace_id: uuidSchema, user_id: uuidSchema, role: z.string(), is_active: z.boolean(), is_proxy: z.boolean(),
}).strip();
const reviewedSchema = (expected) => z.object({ userId: uuidSchema, expected }).strict();

async function readGroupRows(operation, many = false) {
  let response;
  try { response = await operation(); } catch { throw groupUnavailable(); }
  if (!response || response.error) throw groupUnavailable();
  if (many) {
    if (!Array.isArray(response.data)) throw groupUnavailable();
    return response.data;
  }
  return response.data ?? null;
}

async function assertGroupAdmin({ workspaceId, callerId, userId }) {
  if (!callerSchema.safeParse({ workspaceId, callerId, userId }).success) throw new ValidationError('Invalid group context');
  const raw = await readGroupRows(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!raw) throw new ForbiddenError('Active admin membership required');
  const actor = actorRowSchema.safeParse(raw);
  if (!actor.success) throw groupUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || actor.data.role !== 'admin' || !actor.data.is_active || actor.data.is_proxy) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }
}

// Every selected member must exist, unremoved, in this workspace: nothing is skipped.
async function readSelectedMembers(workspaceId, memberIds) {
  if (!memberIds.length) return [];
  const rows = await readGroupRows(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, display_name, role, is_proxy, is_active')
    .eq('workspace_id', workspaceId).in('id', memberIds).is('deleted_at', null), true);
  const parsed = rows.map((row) => memberRowSchema.safeParse(row));
  if (parsed.some((row) => !row.success)) throw groupUnavailable();
  const byId = new Map(parsed.map((row) => [row.data.id, row.data]));
  if (parsed.some((row) => row.data.workspace_id !== workspaceId)
      || memberIds.some((id) => !byId.has(id))) {
    throw new BusinessRuleError('One or more selected members are not valid members of this workspace');
  }
  return memberIds.map((id) => {
    const { workspace_id, ...member } = byId.get(id);
    return groupMemberSchema.parse(member);
  });
}

async function readGroupRow(workspaceId, groupId) {
  const raw = await readGroupRows(() => supabaseAdmin.from('groups').select(GROUP_ROW_COLUMNS)
    .eq('id', groupId).eq('workspace_id', workspaceId).maybeSingle());
  if (!raw) throw new NotFoundError('Group not found');
  const group = groupRowSchema.safeParse(raw);
  if (!group.success || group.data.id !== groupId || group.data.workspace_id !== workspaceId) throw groupUnavailable();
  return group.data;
}

async function readGroupMemberCount(groupId) {
  let response;
  try {
    response = await supabaseAdmin.from('group_members').select('id', { count: 'exact', head: true }).eq('group_id', groupId);
  } catch { throw groupUnavailable(); }
  if (!response || response.error || !Number.isSafeInteger(response.count) || response.count < 0) throw groupUnavailable();
  return response.count;
}

async function groupSnapshotContext({ workspaceId, groupId, callerId }) {
  const group = await readGroupRow(workspaceId, groupId);
  return {
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin', group_id: group.id, name: group.name,
    description: group.description, created_by: group.created_by, created_at: group.created_at,
    updated_at: group.updated_at, member_count: await readGroupMemberCount(groupId),
  };
}

const sameContext = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const reviewedFailureCodes = ['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'];
async function freshOrConflict(read, expected, message) {
  let current;
  try { current = await read(); } catch (err) {
    if (reviewedFailureCodes.includes(err.code)) throw new ConflictError('The reviewed group request is no longer available');
    throw err;
  }
  if (!sameContext(current, expected)) throw new ConflictError(message);
}

/** Fresh admin-scoped context for creating a group with an exact, valid member set. */
async function getGroupCreationContext({ workspaceId, callerId, userId, memberIds }) {
  await assertGroupAdmin({ workspaceId, callerId, userId });
  const ids = z.array(uuidSchema).max(GROUP_MEMBER_LIMIT).parse(memberIds);
  if (new Set(ids).size !== ids.length) throw new ValidationError('Duplicate members in selection');
  return groupCreationContextSchema.parse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    members: await readSelectedMembers(workspaceId, ids),
  });
}

/** Creates one group and its initial members, or (on a definite member failure) nothing. */
async function createReviewedGroup({ workspaceId, groupId, actorMemberId, actorCtx, reviewedCreation, name, description }) {
  const reviewed = reviewedSchema(groupCreationContextSchema).safeParse(reviewedCreation);
  const request = createGroupArgumentsSchema.safeParse({ name, ...(description ? { description } : {}) });
  if (!reviewed.success || !request.success || !uuidSchema.safeParse(groupId).success
      || !callerSchema.safeParse({ workspaceId, callerId: actorMemberId, userId: reviewed.data?.userId }).success) {
    throw new ValidationError('Invalid reviewed group creation');
  }
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Group creation must use the reviewed workspace and admin');
  }
  const memberIds = expected.members.map((member) => member.id);
  const groupName = request.data.name;
  const groupDescription = request.data.description ? request.data.description : null;

  // The group takes the proposal's ID, so a repeated request finds the same row
  // instead of creating a second group.
  const existing = await readGroupRows(() => supabaseAdmin.from('groups').select(GROUP_ROW_COLUMNS)
    .eq('id', groupId).maybeSingle());
  if (existing) {
    const stored = groupRowSchema.safeParse(existing);
    if (!stored.success || stored.data.id !== groupId || stored.data.workspace_id !== workspaceId
        || stored.data.created_by !== actorMemberId || stored.data.name !== groupName
        || stored.data.description !== groupDescription) {
      throw new ConflictError('The group key belongs to a different or changed group');
    }
    const present = memberIds.length ? await readGroupRows(() => supabaseAdmin.from('group_members')
      .select('workspace_member_id').eq('group_id', groupId).in('workspace_member_id', memberIds), true) : [];
    if (new Set(present.map((row) => row.workspace_member_id)).size !== memberIds.length) throw groupIndeterminate();
    return { group: stored.data, member_ids: memberIds, idempotent: true };
  }

  await freshOrConflict(() => getGroupCreationContext({ workspaceId, callerId: actorMemberId,
    userId: reviewed.data.userId, memberIds }), expected, 'The selected members changed since review');

  let created;
  try {
    created = await supabaseAdmin.from('groups')
      .insert({ id: groupId, workspace_id: workspaceId, name: groupName, description: groupDescription, created_by: actorMemberId })
      .select(GROUP_ROW_COLUMNS).single();
  } catch { throw groupIndeterminate(); } // May have committed: never replayed.
  if (created.error) throw groupUnavailable();
  const group = groupRowSchema.safeParse(created.data);
  if (!group.success || group.data.workspace_id !== workspaceId || group.data.created_by !== actorMemberId
      || group.data.name !== groupName || group.data.description !== groupDescription) throw groupIndeterminate();

  if (memberIds.length) {
    const rows = memberIds.map((id) => ({ group_id: group.data.id, workspace_member_id: id, added_by: actorMemberId }));
    let members;
    try {
      members = await supabaseAdmin.from('group_members')
        .upsert(rows, { onConflict: 'group_id,workspace_member_id', ignoreDuplicates: true }).select('workspace_member_id');
    } catch { throw groupIndeterminate(); }
    if (members.error) {
      // A definite failure: remove the group created moments ago so the request is all-or-nothing.
      let cleaned = false;
      try {
        const removal = await supabaseAdmin.from('groups').delete().eq('id', group.data.id)
          .eq('workspace_id', workspaceId).eq('created_by', actorMemberId);
        cleaned = !removal.error;
      } catch { cleaned = false; }
      if (cleaned) throw groupUnavailable();
      throw groupIndeterminate();
    }
    const inserted = new Set((members.data || []).map((row) => row.workspace_member_id));
    if (!Array.isArray(members.data) || inserted.size !== memberIds.length || memberIds.some((id) => !inserted.has(id))) {
      throw groupIndeterminate();
    }
  }

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_CREATED, targetType: 'group', targetId: group.data.id,
    metadata: { name: group.data.name, initial_member_count: memberIds.length } });
  return { group: group.data, member_ids: memberIds, idempotent: false };
}

/** Fresh admin-scoped context for updating one group. */
async function getGroupContext({ workspaceId, groupId, callerId, userId }) {
  await assertGroupAdmin({ workspaceId, callerId, userId });
  if (!uuidSchema.safeParse(groupId).success) throw new ValidationError('Invalid group');
  return groupContextSchema.parse(await groupSnapshotContext({ workspaceId, groupId, callerId }));
}

/** Updates the reviewed group only while its version (updated_at) is unchanged. */
async function updateReviewedGroup({ workspaceId, groupId, actorMemberId, actorCtx, reviewedUpdate, changes }) {
  const reviewed = reviewedSchema(groupContextSchema).safeParse(reviewedUpdate);
  const request = updateGroupArgumentsSchema.safeParse(changes);
  if (!reviewed.success || !request.success || !callerSchema.safeParse({ workspaceId, callerId: actorMemberId, userId: reviewed.data?.userId }).success) {
    throw new ValidationError('Invalid reviewed group update');
  }
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.group_id !== groupId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Group update must use the reviewed workspace, group and admin');
  }
  await freshOrConflict(() => getGroupContext({ workspaceId, groupId, callerId: actorMemberId, userId: reviewed.data.userId }),
    expected, 'The group changed since review');

  const updates = {};
  if (request.data.name !== undefined) updates.name = request.data.name;
  if (request.data.description !== undefined) updates.description = request.data.description === '' ? null : request.data.description;
  updates.updated_at = new Date().toISOString();
  let response;
  try {
    response = await supabaseAdmin.from('groups').update(updates).eq('id', groupId).eq('workspace_id', workspaceId)
      .eq('updated_at', expected.updated_at).select(GROUP_ROW_COLUMNS);
  } catch { throw groupIndeterminate(); }
  if (response.error) throw groupUnavailable();
  if (!Array.isArray(response.data)) throw groupIndeterminate();
  if (response.data.length === 0) throw new ConflictError('The group changed since review');
  const group = groupRowSchema.safeParse(response.data[0]);
  const wantName = updates.name ?? expected.name;
  const wantDescription = updates.description !== undefined ? updates.description : expected.description;
  if (response.data.length !== 1 || !group.success || group.data.id !== groupId || group.data.workspace_id !== workspaceId
      || group.data.name !== wantName || group.data.description !== wantDescription) throw groupIndeterminate();

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_UPDATED, targetType: 'group', targetId: groupId,
    metadata: { fields: Object.keys(updates).filter((key) => key !== 'updated_at') } });
  return { group: group.data };
}

/** Deletes the reviewed group only while its version is unchanged; an uncertain outcome is never replayed. */
async function deleteReviewedGroup({ workspaceId, groupId, actorMemberId, actorCtx, reviewedDeletion }) {
  const reviewed = reviewedSchema(groupContextSchema).safeParse(reviewedDeletion);
  if (!reviewed.success || !callerSchema.safeParse({ workspaceId, callerId: actorMemberId, userId: reviewed.data?.userId }).success) {
    throw new ValidationError('Invalid reviewed group deletion');
  }
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.group_id !== groupId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Group deletion must use the reviewed workspace, group and admin');
  }
  await freshOrConflict(() => getGroupContext({ workspaceId, groupId, callerId: actorMemberId, userId: reviewed.data.userId }),
    expected, 'The group or its members changed since review');

  let response;
  try {
    response = await supabaseAdmin.from('groups').delete().eq('id', groupId).eq('workspace_id', workspaceId)
      .eq('updated_at', expected.updated_at).select(GROUP_ROW_COLUMNS);
  } catch { throw groupIndeterminate(); }
  if (response.error) throw groupUnavailable();
  if (!Array.isArray(response.data)) throw groupIndeterminate();
  if (response.data.length === 0) throw new ConflictError('The group changed since review');
  const group = groupRowSchema.safeParse(response.data[0]);
  if (response.data.length !== 1 || !group.success || group.data.id !== groupId || group.data.workspace_id !== workspaceId
      || group.data.name !== expected.name || group.data.updated_at !== expected.updated_at) throw groupIndeterminate();

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_DELETED, targetType: 'group', targetId: groupId,
    metadata: { name: group.data.name, memberships_at_review: expected.member_count } });
  return { group: group.data };
}

/** Fresh admin-scoped context for adding an exact, valid member set to one group. */
async function getGroupMembersContext({ workspaceId, groupId, memberIds, callerId, userId }) {
  await assertGroupAdmin({ workspaceId, callerId, userId });
  const ids = z.array(uuidSchema).min(1).max(GROUP_MEMBER_LIMIT).parse(memberIds);
  if (new Set(ids).size !== ids.length) throw new ValidationError('Duplicate members in selection');
  const snapshot = await groupSnapshotContext({ workspaceId, groupId, callerId });
  const members = await readSelectedMembers(workspaceId, ids);
  const existing = await readGroupRows(() => supabaseAdmin.from('group_members')
    .select('workspace_member_id').eq('group_id', groupId).in('workspace_member_id', ids), true);
  const present = new Set(existing.map((row) => row.workspace_member_id));
  return groupMembersContextSchema.parse({
    ...snapshot, members: members.map((member) => ({ ...member, already_in_group: present.has(member.id) })),
  });
}

/** Adds the reviewed members; those already present are reported, never counted as added. */
async function addReviewedGroupMembers({ workspaceId, groupId, actorMemberId, actorCtx, reviewedAddition }) {
  const reviewed = reviewedSchema(groupMembersContextSchema).safeParse(reviewedAddition);
  if (!reviewed.success || !callerSchema.safeParse({ workspaceId, callerId: actorMemberId, userId: reviewed.data?.userId }).success) {
    throw new ValidationError('Invalid reviewed group member addition');
  }
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.group_id !== groupId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Group member addition must use the reviewed workspace, group and admin');
  }
  const memberIds = expected.members.map((member) => member.id);
  await freshOrConflict(() => getGroupMembersContext({ workspaceId, groupId, memberIds, callerId: actorMemberId,
    userId: reviewed.data.userId }), expected, 'The group or selected members changed since review');

  const rows = memberIds.map((id) => ({ group_id: groupId, workspace_member_id: id, added_by: actorMemberId }));
  let response;
  try {
    response = await supabaseAdmin.from('group_members')
      .upsert(rows, { onConflict: 'group_id,workspace_member_id', ignoreDuplicates: true }).select('workspace_member_id');
  } catch { throw groupIndeterminate(); }
  if (response.error) throw groupUnavailable();
  if (!Array.isArray(response.data)) throw groupIndeterminate();
  const insertedIds = new Set(response.data.map((row) => row.workspace_member_id));
  if ([...insertedIds].some((id) => !memberIds.includes(id))) throw groupIndeterminate();

  // Every selected member must now belong to the group, however it got there.
  let members;
  try {
    members = await readGroupRows(() => supabaseAdmin.from('group_members')
      .select('workspace_member_id').eq('group_id', groupId).in('workspace_member_id', memberIds), true);
  } catch { throw groupIndeterminate(); }
  const nowPresent = new Set(members.map((row) => row.workspace_member_id));
  if (memberIds.some((id) => !nowPresent.has(id))) throw groupIndeterminate();

  const added = insertedIds.size;
  if (added > 0) {
    await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_MEMBERS_ADDED, targetType: 'group', targetId: groupId,
      metadata: { added_count: added } });
  }
  return { group_id: groupId, member_ids: memberIds, added_count: added, already_in_group_count: memberIds.length - added };
}

module.exports = {
  listGroups, createGroup, getGroup, updateGroup, addGroupMembers, removeGroupMember, deleteGroup,
  getGroupCreationContext, createReviewedGroup, getGroupContext, updateReviewedGroup,
  getGroupMembersContext, addReviewedGroupMembers, deleteReviewedGroup,
};
