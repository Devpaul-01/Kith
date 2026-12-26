// src/services/group.service.js
//
// The service-role client bypasses RLS, so every function here is what keeps a
// group inside its workspace. Never look a group up by id alone.
//
// Multi-row writes go through database functions (migrations/001_schema.sql) so
// they succeed or fail as a whole.

const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError } = require('../utils/errors');
const audit = require('./audit.service');
const auditSubject = require('./audit-subject');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');

// "No description" is stored one way: NULL.
const blankToNull = (text) => (typeof text === 'string' && !text.trim() ? null : text);

// !inner drops the group_members row itself when its member is filtered out.
const MEMBER_EMBED = 'workspace_members!group_members_workspace_member_id_fkey!inner';

// Removing someone from a workspace keeps their group_members rows (history), so
// every read has to leave them out.
function onlyLiveMembers(query, workspaceId) {
  return query
    .eq('group_members.workspace_members.workspace_id', workspaceId)
    .is('group_members.workspace_members.deleted_at', null);
}

async function assertGroupInWorkspace(workspaceId, groupId, columns = 'id') {
  const { data, error } = await supabaseAdmin
    .from('groups').select(columns).eq('id', groupId).eq('workspace_id', workspaceId).maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Group not found');
  return data;
}

async function listGroups({ workspaceId }) {
  const query = supabaseAdmin
    .from('groups')
    .select(`
      id, 
      name, 
      description, 
      created_at,
      group_members!group_members_group_id_fkey (
        id,
        ${MEMBER_EMBED} (
          id,
          display_name,
          role,
          is_proxy
        )
      )
    `)
    .eq('workspace_id', workspaceId);

  const { data: groups, error } = await onlyLiveMembers(query, workspaceId)
    .order('name', { ascending: true });

  if (error) throw new Error(error.message);

  return (groups || []).map((g) => ({
    ...g,
    member_count: (g.group_members || []).length,
    members: (g.group_members || []).map((gm) => gm.workspace_members),
    group_members: undefined,
  }));
}

async function createGroup({ workspaceId, name, description, memberIds = [], actorMemberId, actorCtx }) {
  const { data, error } = await supabaseAdmin.rpc('create_group_with_members', {
    p_workspace_id: workspaceId,
    p_name:         name,
    p_description:  blankToNull(description) ?? null,
    p_created_by:   actorMemberId,
    p_member_ids:   memberIds,
  });

  if (error) throw new Error(error.message);
  const { group, added_count: addedCount } = data;

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_CREATED, targetType: 'group', targetId: group.id, metadata: { name: group.name, initial_member_count: addedCount } });

  return group;
}

async function getGroup({ workspaceId, groupId }) {
  const query = supabaseAdmin
    .from('groups')
    .select(`
      *,
      group_members!group_members_group_id_fkey (
        id,
        added_at,
        added_by,
        ${MEMBER_EMBED} (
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
    .eq('workspace_id', workspaceId);

  const { data: group, error } = await onlyLiveMembers(query, workspaceId).maybeSingle();

  if (error) throw new Error(error.message);
  if (!group) throw new NotFoundError('Group not found');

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
  if (data.description !== undefined) updates.description = blankToNull(data.description);

  // Nothing to change: still only answer for a group of this workspace.
  if (!Object.keys(updates).length) {
    return assertGroupInWorkspace(workspaceId, groupId, '*');
  }

  updates.updated_at = new Date().toISOString();

  const { data: group, error } = await supabaseAdmin
    .from('groups').update(updates).eq('id', groupId).eq('workspace_id', workspaceId).select().maybeSingle();

  if (error) throw new Error(error.message);
  if (!group) throw new NotFoundError('Group not found');

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_UPDATED, targetType: 'group', targetId: groupId, metadata: { group_name: group.name, fields: Object.keys(updates).filter((k) => k !== 'updated_at') } });

  return group;
}

async function addGroupMembers({ workspaceId, groupId, memberIds, actorMemberId, actorCtx }) {
  const { data, error } = await supabaseAdmin.rpc('add_group_members_atomic', {
    p_workspace_id: workspaceId,
    p_group_id:     groupId,
    p_member_ids:   memberIds,
    p_added_by:     actorMemberId,
  });

  if (error) throw new Error(error.message);
  if (data.status === 'not_found') throw new NotFoundError('Group not found');
  const { added_count: added, invalid_count: invalid } = data;

  if (added > 0) {
    await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_MEMBERS_ADDED, targetType: 'group', targetId: groupId, metadata: { group_name: await auditSubject.groupName(groupId), added_count: added } });
  }

  // Existing response contract: `already_in_group` covers every requested id that
  // was not newly added, unknown ids included. `invalid_count` says how many of
  // those were not live members of this workspace.
  return { added_count: added, already_in_group: memberIds.length - added, invalid_count: invalid };
}

async function removeGroupMember({ workspaceId, groupId, memberId, actorCtx }) {
  // group_members has no workspace column, so prove ownership of the group first.
  // A group never changes workspace, so this cannot go stale before the delete.
  const group = await assertGroupInWorkspace(workspaceId, groupId, 'name');

  const { error, count } = await supabaseAdmin
    .from('group_members')
    .delete({ count: 'exact' })
    .eq('group_id', groupId)
    .eq('workspace_member_id', memberId);

  if (error) throw new Error(error.message);
  if (count > 0) {
    await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_MEMBER_REMOVED, targetType: 'group', targetId: groupId, metadata: { workspace_member_id: memberId, group_name: group.name, member_name: await auditSubject.memberName(memberId) } });
  }
}

async function deleteGroup({ workspaceId, groupId, actorCtx }) {
  // The deleted row is returned, so the name is the one that was actually removed.
  const { data, error } = await supabaseAdmin.from('groups').delete().eq('id', groupId).eq('workspace_id', workspaceId).select('id, name').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Group not found');

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.GROUP_DELETED, targetType: 'group', targetId: groupId, metadata: { name: data.name } });
}

module.exports = { listGroups, createGroup, getGroup, updateGroup, addGroupMembers, removeGroupMember, deleteGroup };
