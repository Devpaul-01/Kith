// src/services/invite.service.js
//
// Preserves the atomic-claim pattern for acceptInvite and the
// uniform-200-response-shape pattern for previewInvite.

const { supabaseAdmin }  = require('../config/supabase');
const { NotFoundError, ConflictError, BusinessRuleError } = require('../utils/errors');
const { generateToken }  = require('../utils/crypto');
const notification       = require('./notification.service');
const audit              = require('./audit.service');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');

async function createInvite({ workspaceId, actorMemberId, actorCtx }) {
  const token     = generateToken(24);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabaseAdmin
    .from('invite_links')
    .insert({ workspace_id: workspaceId, token, created_by: actorMemberId, expires_at: expiresAt })
    .select()
    .single();

  if (error) throw new Error(error.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_INVITED, targetType: 'invite_link', targetId: data.id, metadata: { valid_for_days: 7 } });

  return { token, invite_url: `${process.env.FRONTEND_URL}/invite/${token}`, expires_at: expiresAt };
}

// Deliberately returns { is_valid: false, error } for every failure case
// (not found / expired / used) rather than distinct 404/410 — this
// avoids invite-token enumeration on this public, unauthenticated
// endpoint.
async function previewInvite({ token }) {
  const { data: invite, error } = await supabaseAdmin
    .from('invite_links')
    .select('*, workspaces!invite_links_workspace_id_fkey(id, name), created_by_member:workspace_members!created_by(display_name)')
    .eq('token', token)
    .maybeSingle();

  // One message for not-found / expired / used, so this public endpoint
  // cannot be used to tell those states apart.
  if (error || !invite || new Date(invite.expires_at) < new Date() || invite.used_at) {
    return { is_valid: false, error: 'This invite is invalid or no longer available' };
  }

  const { data: containers } = await supabaseAdmin
    .from('containers')
    .select('name, container_type')
    .eq('workspace_id', invite.workspaces.id)
    .eq('status', 'active')
    .is('deleted_at', null)
    .limit(3);

  // Pre-login visitors only learn that the pools exist (name and kind). Ids,
  // budgets and how much has been paid are for members (SEC-005).
  const containerPreview = (containers || []).map((c) => ({ name: c.name, container_type: c.container_type }));

  return {
    is_valid: true,
    workspace_name:            invite.workspaces.name,
    invited_by_name:           invite.created_by_member?.display_name,
    active_containers_preview: containerPreview,
  };
}

// Invite is claimed via a single atomic conditional UPDATE
// (`WHERE used_at IS NULL`) instead of check-then-act, closing the
// double-accept race.
async function acceptInvite({ token, userId, actorCtx }) {
  const { data: invite, error: invErr } = await supabaseAdmin
    .from('invite_links')
    .select('*, workspaces!invite_links_workspace_id_fkey(*)')
    .eq('token', token)
    .maybeSingle();

  if (invErr) throw new Error(invErr.message);
  if (!invite) throw new NotFoundError('Invite not found');
  if (new Date(invite.expires_at) < new Date()) throw new BusinessRuleError('This invite has expired');
  if (invite.used_at) throw new BusinessRuleError('This invite has already been used');

  const { data: existingMember } = await supabaseAdmin
    .from('workspace_members')
    .select('id')
    .eq('workspace_id', invite.workspace_id)
    .eq('user_id', userId)
    .is('deleted_at', null)
    .maybeSingle();

  if (existingMember) throw new ConflictError('You are already a member of this workspace');

  const { data: claimedInvite, error: claimErr } = await supabaseAdmin
    .from('invite_links')
    .update({ used_at: new Date().toISOString(), used_by_user_id: userId })
    .eq('id', invite.id)
    .is('used_at', null)
    .select()
    .maybeSingle();

  if (claimErr) throw new Error(claimErr.message);
  if (!claimedInvite) {
    throw new BusinessRuleError('This invite has already been used');
  }

  const { data: user } = await supabaseAdmin.from('users').select('full_name').eq('id', userId).single();
  const displayName    = user?.full_name || 'New Member';

  const { data: member, error: memErr } = await supabaseAdmin
    .from('workspace_members')
    .insert({ workspace_id: invite.workspace_id, user_id: userId, role: 'member', display_name: displayName, invite_status: 'accepted', invited_at: new Date().toISOString(), joined_at: new Date().toISOString() })
    .select()
    .single();

  if (memErr) {
    // The claim and the member insert are separate calls; release the claim so a
    // failed insert doesn't burn the invite.
    await supabaseAdmin.from('invite_links').update({ used_at: null, used_by_user_id: null }).eq('id', invite.id);
    throw new Error(memErr.message);
  }

  const workspace = invite.workspaces;

  const { data: admins } = await supabaseAdmin
    .from('workspace_members').select('id').eq('workspace_id', workspace.id).eq('role', 'admin').eq('is_active', true).is('deleted_at', null);

  await notification.send({ type: 'invite_accepted', workspaceId: workspace.id, recipientIds: (admins || []).map((a) => a.id), variables: { actor: member.display_name, workspace: workspace.name } });

  // This route is not under /workspaces/:workspaceId, so audit.fromReq() has no
  // membership to read: without these two the entry is stored with no workspace and
  // never appears on anyone's Activities page. The person joining is the actor.
  await audit.log({
    ...actorCtx,
    workspaceId:   workspace.id,
    actorMemberId: member.id,
    action:        AUDIT_ACTIONS.MEMBER_ACCEPTED,
    targetType:    'workspace_member',
    targetId:      member.id,
    metadata:      { member_name: member.display_name },
  });

  return { workspace, member };
}

async function listInvites({ workspaceId }) {
  const { data, error } = await supabaseAdmin
    .from('invite_links')
    .select('*, created_by_member:workspace_members!created_by(display_name)')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message);

  return (data || []).map((i) => ({ ...i, created_by_name: i.created_by_member?.display_name, created_by_member: undefined }));
}

async function revokeInvite({ workspaceId, inviteId }) {
  const { data, error } = await supabaseAdmin
    .from('invite_links').delete().eq('id', inviteId).eq('workspace_id', workspaceId).select('id').maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Invite not found');
}

module.exports = { createInvite, previewInvite, acceptInvite, listInvites, revokeInvite };
