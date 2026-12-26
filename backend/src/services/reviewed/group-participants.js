const { supabaseAdmin, read, readContainer, unavailable } = require('./shared');
const { NotFoundError, BusinessRuleError } = require('../../utils/errors');
const audit = require('../audit.service');
const { AUDIT_ACTIONS } = require('../../constants/audit-actions');

const MAX_ADDED = 50;

async function load({ workspaceId, ids }) {
  const container = await readContainer({ workspaceId, containerId: ids.container_id });
  if (container.status !== 'active' || !['event', 'recurring'].includes(container.container_type)) {
    throw new BusinessRuleError('Participants can only be added to an active event or recurring container');
  }
  const group = await read(supabaseAdmin.from('groups').select('id, name')
    .eq('id', ids.group_id).eq('workspace_id', workspaceId).maybeSingle());
  if (!group) throw new NotFoundError('Group not found');
  const links = await read(supabaseAdmin.from('group_members').select('workspace_member_id').eq('group_id', ids.group_id));
  const memberIds = links.map((link) => link.workspace_member_id);
  if (memberIds.length === 0) throw new BusinessRuleError('That group has no members');
  // Inactive and removed members are never added.
  const active = await read(supabaseAdmin.from('workspace_members').select('id, display_name')
    .eq('workspace_id', workspaceId).in('id', memberIds).eq('is_active', true).is('deleted_at', null).order('id'));
  const existing = await read(supabaseAdmin.from('container_participants').select('workspace_member_id')
    .eq('container_id', ids.container_id));
  const present = new Set(existing.map((row) => row.workspace_member_id));
  const toAdd = active.filter((member) => !present.has(member.id));
  if (toAdd.length === 0) throw new BusinessRuleError('Everyone active in that group is already a participant');
  if (toAdd.length > MAX_ADDED) throw new BusinessRuleError(`A group of more than ${MAX_ADDED} new participants must be added in the app`);
  return { container_name: container.name, group_name: group.name, enable_money: container.enable_money,
    enable_tasks: container.enable_tasks, to_add: toAdd.map((member) => ({ id: member.id, name: member.display_name.slice(0, 40) })),
    already_in: active.length - toAdd.length, inactive: memberIds.length - active.length };
}

/** Adds exactly the reviewed members. Anyone added meanwhile is skipped by the unique key. */
async function apply({ ids, view, parameters, callerId, actorCtx }) {
  const { error } = await supabaseAdmin.from('container_participants').upsert(view.to_add.map((member) => ({
    container_id: ids.container_id, workspace_member_id: member.id, money_enabled: parameters.money_enabled,
    tasks_enabled: parameters.tasks_enabled, added_by: callerId,
  })), { onConflict: 'container_id,workspace_member_id', ignoreDuplicates: true });
  if (error) throw unavailable();
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED, targetType: 'container',
    targetId: ids.container_id, metadata: { group_id: ids.group_id, count: view.to_add.length } });
  return { target_id: ids.container_id };
}

module.exports = { load, apply, MAX_ADDED };
