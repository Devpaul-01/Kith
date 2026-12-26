const { supabaseAdmin, read } = require('./shared');
const { NotFoundError } = require('../../utils/errors');

async function load({ workspaceId, ids }) {
  const group = await read(supabaseAdmin.from('groups').select('id, name')
    .eq('id', ids.group_id).eq('workspace_id', workspaceId).maybeSingle());
  if (!group) throw new NotFoundError('Group not found');
  const links = await read(supabaseAdmin.from('group_members').select('workspace_member_id').eq('group_id', ids.group_id));
  if (!links.some((link) => link.workspace_member_id === ids.member_id)) throw new NotFoundError('That person is not in the group');
  const member = await read(supabaseAdmin.from('workspace_members').select('display_name')
    .eq('id', ids.member_id).eq('workspace_id', workspaceId).maybeSingle());
  if (!member) throw new NotFoundError('Member not found');
  return { group_name: group.name, member_name: member.display_name, member_count: links.length };
}

async function apply({ ids, actorCtx }) {
  const groups = require('../group.service');
  await groups.removeGroupMember({ groupId: ids.group_id, memberId: ids.member_id, actorCtx });
  return { target_id: ids.member_id };
}

module.exports = { load, apply };
