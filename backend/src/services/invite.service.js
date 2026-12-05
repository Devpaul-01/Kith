// src/services/invite.service.js
//
// Preserves the atomic-claim pattern for acceptInvite and the
// uniform-200-response-shape pattern for previewInvite.

const { supabaseAdmin }  = require('../config/supabase');
const { z } = require('zod');
const { AppError, NotFoundError, ConflictError, BusinessRuleError, ForbiddenError, ValidationError } = require('../utils/errors');
const { generateToken }  = require('../utils/crypto');
const notification       = require('./notification.service');
const audit              = require('./audit.service');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { PAID_STATUSES } = require('../constants/ledger-status');
const { inviteRevocationContextSchema, inviteCreationContextSchema, INVITE_VALIDITY_DAYS } = require('../validators/invite.validator');

async function createInvite({ workspaceId, actorMemberId, actorCtx }) {
  const token     = generateToken(24);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabaseAdmin
    .from('invite_links')
    .insert({ workspace_id: workspaceId, token, created_by: actorMemberId, expires_at: expiresAt })
    .select()
    .single();

  if (error) throw new Error(error.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_INVITED, targetType: 'invite_link', targetId: data.id });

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
    .select('id, name, container_type, enable_money, budget_target, budget_currency, ledger_entries(base_amount, status)')
    .eq('workspace_id', invite.workspaces.id)
    .eq('status', 'active')
    .is('deleted_at', null)
    .limit(3);

  const containerPreview = (containers || []).map((c) => ({
    id: c.id, name: c.name, container_type: c.container_type, enable_money: c.enable_money,
    budget_target: c.budget_target, budget_currency: c.budget_currency,
    total_confirmed_base: (c.ledger_entries || []).filter((le) => PAID_STATUSES.includes(le.status)).reduce((s, le) => s + parseFloat(le.base_amount || 0), 0),
  }));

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

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_ACCEPTED, targetType: 'workspace_member', targetId: member.id });

  return { workspace, member };
}

async function listInvites({ workspaceId, statusFilter, pagination }) {
  const asOf = new Date(Date.now()).toISOString();
  let query = supabaseAdmin
    .from('invite_links')
    .select(`${pagination ? 'id, created_by, created_at, expires_at, used_at' : '*'}, created_by_member:workspace_members!created_by(display_name)`, pagination ? { count: 'exact' } : undefined)
    .eq('workspace_id', workspaceId)
    .eq('created_by_member.workspace_id', workspaceId)
    .order('created_at', { ascending: false });

  if (statusFilter === 'used') query = query.not('used_at', 'is', null);
  if (statusFilter === 'available') query = query.is('used_at', null).gte('expires_at', asOf);
  if (statusFilter === 'expired') query = query.is('used_at', null).lt('expires_at', asOf);
  if (pagination) query = query.order('id', { ascending: true }).range(pagination.offset, pagination.offset + pagination.perPage - 1);
  const { data, error, count } = await query;
  if (error || (pagination && (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0))) {
    throw new AppError('Invites are unavailable. Please try again.', 503, 'INVITES_UNAVAILABLE');
  }

  const invites = (data || []).map((i) => {
    if (pagination && !Number.isFinite(Date.parse(i.expires_at))) {
      throw new AppError('Invite expiry is unavailable. Please try again.', 503, 'INVITES_UNAVAILABLE');
    }
    return { ...i, created_by_name: i.created_by_member?.display_name, created_by_member: undefined,
      ...(pagination ? { status: i.used_at ? 'used' : Date.parse(i.expires_at) < Date.parse(asOf) ? 'expired' : 'available' } : {}),
    };
  });
  return pagination ? { invites, count, asOf } : invites;
}

async function revokeInvite({ workspaceId, inviteId }) {
  const { data, error } = await supabaseAdmin
    .from('invite_links').delete().eq('id', inviteId).eq('workspace_id', workspaceId).select('id').maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Invite not found');
}

// ── Agent revoke_invite (reviewed, admin-only) ────────────────────────────
// The ordinary revokeInvite above is unchanged. The reviewed path never selects the
// invite token, only removes an UNUSED invite, and deletes with one conditional
// statement so a concurrent acceptance can never be erased.
const INVITE_REVIEW_COLUMNS = 'id, workspace_id, created_by, created_at, expires_at, used_at';
const inviteUnavailable = () => new AppError('Invites are unavailable. Please try again.', 503, 'INVITES_UNAVAILABLE');
const inviteIndeterminate = () => new AppError('The invite revocation could not be verified.', 503, 'INVITE_REVOCATION_INDETERMINATE');
const uuidSchema = z.string().uuid();
const inviteCallerSchema = z.object({ workspaceId: uuidSchema, inviteId: uuidSchema, callerId: uuidSchema, userId: uuidSchema }).strict();
const inviteRowSchema = z.object({
  id: uuidSchema, workspace_id: uuidSchema, created_by: uuidSchema, created_at: z.string().datetime({ offset: true }),
  expires_at: z.string().datetime({ offset: true }), used_at: z.string().datetime({ offset: true }).nullable(),
}).strip();
const inviteActorRowSchema = z.object({
  id: uuidSchema, workspace_id: uuidSchema, user_id: uuidSchema, role: z.string(), is_active: z.boolean(), is_proxy: z.boolean(),
}).strip();
const inviteCreatorRowSchema = z.object({ id: uuidSchema, workspace_id: uuidSchema, display_name: z.string().min(1).max(100) }).strip();
const reviewedRevocationSchema = z.object({ userId: uuidSchema, expected: inviteRevocationContextSchema }).strict();

async function readInviteRow(operation) {
  let response;
  try { response = await operation(); } catch { throw inviteUnavailable(); }
  if (!response || response.error) throw inviteUnavailable();
  return response.data ?? null;
}

/** Fresh admin-scoped context for revoking one unused invite (never reads the token). */
async function getInviteRevocationContext({ workspaceId, inviteId, callerId, userId }) {
  if (!inviteCallerSchema.safeParse({ workspaceId, inviteId, callerId, userId }).success) {
    throw new ValidationError('Invalid invite revocation context');
  }
  const actorRaw = await readInviteRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active admin membership required');
  const actor = inviteActorRowSchema.safeParse(actorRaw);
  if (!actor.success) throw inviteUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || actor.data.role !== 'admin' || !actor.data.is_active || actor.data.is_proxy) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }

  const inviteRaw = await readInviteRow(() => supabaseAdmin.from('invite_links').select(INVITE_REVIEW_COLUMNS)
    .eq('id', inviteId).eq('workspace_id', workspaceId).maybeSingle());
  if (!inviteRaw) throw new NotFoundError('Invite not found');
  const invite = inviteRowSchema.safeParse(inviteRaw);
  if (!invite.success || invite.data.id !== inviteId || invite.data.workspace_id !== workspaceId) throw inviteUnavailable();
  if (invite.data.used_at !== null) {
    throw new BusinessRuleError('A used invite records who joined and cannot be revoked by this tool');
  }

  const creatorRaw = await readInviteRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, display_name').eq('id', invite.data.created_by).eq('workspace_id', workspaceId).maybeSingle());
  const creator = creatorRaw ? inviteCreatorRowSchema.safeParse(creatorRaw) : null;
  if (creator && (!creator.success || creator.data.id !== invite.data.created_by || creator.data.workspace_id !== workspaceId)) {
    throw inviteUnavailable();
  }
  return inviteRevocationContextSchema.parse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: actor.data.role, invite_id: invite.data.id,
    created_by: invite.data.created_by, created_by_name: creator ? creator.data.display_name : null,
    created_at: invite.data.created_at, expires_at: invite.data.expires_at,
    status: Date.parse(invite.data.expires_at) < Date.now() ? 'expired' : 'available',
  });
}

/** Revokes the reviewed unused invite with one conditional delete; uncertain outcomes are never replayed. */
async function revokeReviewedInvite({ workspaceId, inviteId, actorMemberId, reviewedRevocation }) {
  const reviewed = reviewedRevocationSchema.safeParse(reviewedRevocation);
  if (!reviewed.success || !inviteCallerSchema.safeParse({ workspaceId, inviteId, callerId: actorMemberId,
    userId: reviewed.data?.userId }).success) throw new ValidationError('Invalid reviewed invite revocation');
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.invite_id !== inviteId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Invite revocation must use the reviewed workspace, invite and admin');
  }
  let current;
  try {
    current = await getInviteRevocationContext({ workspaceId, inviteId, callerId: actorMemberId, userId: reviewed.data.userId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed invite is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw new ConflictError('The invite changed since review');

  let response;
  try {
    response = await supabaseAdmin.from('invite_links').delete()
      .eq('id', inviteId).eq('workspace_id', workspaceId).eq('created_by', expected.created_by)
      .eq('expires_at', expected.expires_at).is('used_at', null).select(INVITE_REVIEW_COLUMNS);
  } catch { throw inviteIndeterminate(); }
  if (response.error) throw inviteUnavailable();
  if (!Array.isArray(response.data)) throw inviteIndeterminate();
  if (response.data.length === 0) throw new ConflictError('The invite changed or was used since review');
  const row = inviteRowSchema.safeParse(response.data[0]);
  if (response.data.length !== 1 || !row.success || row.data.id !== inviteId || row.data.workspace_id !== workspaceId
      || row.data.created_by !== expected.created_by || row.data.expires_at !== expected.expires_at
      || row.data.used_at !== null) throw inviteIndeterminate();
  return { invite: row.data };
}

// ── Agent create_invite (reviewed, admin-only) ────────────────────────────
// Same seven-day link and native audit as createInvite. The row is created with the
// proposal's ID so a repeat finds it; the token is generated here, returned ONLY from
// the first creation, and never selected back, so a replay can never reveal it.
const reviewedCreationSchema = z.object({ userId: uuidSchema, expected: inviteCreationContextSchema }).strict();
const creationCallerSchema = z.object({ workspaceId: uuidSchema, callerId: uuidSchema, userId: uuidSchema }).strict();

async function assertInviteAdmin({ workspaceId, callerId, userId }) {
  const actorRaw = await readInviteRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active admin membership required');
  const actor = inviteActorRowSchema.safeParse(actorRaw);
  if (!actor.success) throw inviteUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || actor.data.role !== 'admin' || !actor.data.is_active || actor.data.is_proxy) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }
  return actor.data;
}

/** Fresh admin-scoped context for creating an invite link. */
async function getInviteCreationContext({ workspaceId, callerId, userId }) {
  if (!creationCallerSchema.safeParse({ workspaceId, callerId, userId }).success) throw new ValidationError('Invalid invite context');
  const actor = await assertInviteAdmin({ workspaceId, callerId, userId });
  return inviteCreationContextSchema.parse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: actor.role, validity_days: INVITE_VALIDITY_DAYS,
  });
}

const sevenDaysMs = INVITE_VALIDITY_DAYS * 24 * 60 * 60 * 1000;
const inviteCreatedAsExpected = (row, { workspaceId, inviteId, actorMemberId }) => row.id === inviteId
  && row.workspace_id === workspaceId && row.created_by === actorMemberId && row.used_at === null
  // created_at is the database clock and expires_at is computed here, so allow a minute of skew.
  && Math.abs(Date.parse(row.expires_at) - Date.parse(row.created_at) - sevenDaysMs) <= 60 * 1000;

/** Creates one invite; the link is returned only on the first creation and never read back. */
async function createReviewedInvite({ workspaceId, inviteId, actorMemberId, actorCtx, reviewedCreation }) {
  const reviewed = reviewedCreationSchema.safeParse(reviewedCreation);
  if (!reviewed.success || !uuidSchema.safeParse(inviteId).success
      || !creationCallerSchema.safeParse({ workspaceId, callerId: actorMemberId, userId: reviewed.data?.userId }).success) {
    throw new ValidationError('Invalid reviewed invite creation');
  }
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Invite creation must use the reviewed workspace and admin');
  }
  const verify = { workspaceId, inviteId, actorMemberId };

  // A replay returns the stored invite WITHOUT any link; the token is never selected.
  const existing = await readInviteRow(() => supabaseAdmin.from('invite_links').select(INVITE_REVIEW_COLUMNS)
    .eq('id', inviteId).maybeSingle());
  if (existing) {
    const row = inviteRowSchema.safeParse(existing);
    if (!row.success || !inviteCreatedAsExpected(row.data, verify)) {
      throw new ConflictError('The invite key belongs to a different or changed invite');
    }
    return { invite: row.data, idempotent: true };
  }

  let current;
  try {
    current = await getInviteCreationContext({ workspaceId, callerId: actorMemberId, userId: reviewed.data.userId });
  } catch (err) {
    if (['FORBIDDEN'].includes(err.code)) throw new ConflictError('The reviewed invite request is no longer available');
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw new ConflictError('The invite request changed since review');

  const token = generateToken(24);
  const expiresAt = new Date(Date.now() + sevenDaysMs).toISOString();
  let response;
  try {
    response = await supabaseAdmin.from('invite_links')
      .insert({ id: inviteId, workspace_id: workspaceId, token, created_by: actorMemberId, expires_at: expiresAt })
      .select(INVITE_REVIEW_COLUMNS).single();
  } catch { throw inviteIndeterminate(); } // May have committed: never replayed, link never re-shown.
  if (response.error) {
    if (response.error.code === '23505') {
      const winner = await readInviteRow(() => supabaseAdmin.from('invite_links').select(INVITE_REVIEW_COLUMNS)
        .eq('id', inviteId).maybeSingle());
      const row = winner ? inviteRowSchema.safeParse(winner) : null;
      if (!row?.success || !inviteCreatedAsExpected(row.data, verify)) throw inviteIndeterminate();
      return { invite: row.data, idempotent: true };
    }
    throw inviteUnavailable();
  }
  const row = inviteRowSchema.safeParse(response.data);
  if (!row.success || !inviteCreatedAsExpected(row.data, verify)) throw inviteIndeterminate();

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_INVITED, targetType: 'invite_link', targetId: inviteId });
  return { invite: row.data, idempotent: false, token, invite_url: `${process.env.FRONTEND_URL}/invite/${token}` };
}

module.exports = {
  createInvite, previewInvite, acceptInvite, listInvites, revokeInvite, getInviteRevocationContext, revokeReviewedInvite,
  getInviteCreationContext, createReviewedInvite,
};
