// src/services/member.service.js
//
// Preserves all fail-closed guards, the last-admin guard, the
// auth-relevant-field cache invalidation, and the batched profile-audit
// insert.

const { todayInZone } = require('../utils/workspace-time');
const { supabaseAdmin }      = require('../config/supabase');
const { NotFoundError, BusinessRuleError, ForbiddenError, ConflictError } = require('../utils/errors');
const audit = require('./audit.service');
const notification = require('./notification.service');
const logger = require('../utils/logger');
const { computeEngagement } = require('./engagement.service');
const { selectAll } = require('../utils/select-all');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { containsPattern } = require('../utils/ilike');
const { invalidateMembership } = require('./membership-cache.service');
const { getSort } = require('../utils/sorting');
const { PAID_STATUSES } = require('../constants/ledger-status');
const { toMoney, compareMoney } = require('../utils/money');
const { sumCredits } = require('../utils/ledger-math');

const STALE_RECORD_MESSAGE = 'Record was modified by another request. Please refresh and try again.';

const lastAdminError = (actionLabel) => new BusinessRuleError(
  `Cannot ${actionLabel} the last active admin. Promote another member to admin first.`
);

// A "usable" admin can actually sign in and act as one: role admin, active, not
// removed, and linked to a login. A row without a login can hold the role but
// can never use it, so it never counts (audit F-08).
const isUsableAdmin = (m) => m.role === 'admin' && m.is_active !== false && m.user_id !== null;

// The friendly, early half of the last-admin rule, shared by demotion,
// deactivation and removal. It cannot stop two admins removing each other at
// the same moment; the database trigger enforce_workspace_keeps_admin does
// that (audit F-06), and memberWriteError turns its refusal into this message.
async function assertNotLastActiveAdmin({ workspaceId, memberId, actionLabel }) {
  const { data: otherAdmins, error } = await supabaseAdmin
    .from('workspace_members')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('role', 'admin')
    .eq('is_active', true)
    .is('deleted_at', null)
    .not('user_id', 'is', null)
    .neq('id', memberId);

  if (error) throw new Error(error.message);

  if ((otherAdmins || []).length === 0) throw lastAdminError(actionLabel);
}

// A refused write, turned into the answer the caller should get. The database
// code is kept so errorHandler can still map constraint violations (audit F-10).
function memberWriteError(error, actionLabel) {
  if (error.code === 'KTH01') return lastAdminError(actionLabel);
  return Object.assign(new Error(error.message), { code: error.code });
}

// A proxy manager must be a current, active admin of THIS workspace. The foreign
// key behind proxy_managed_by is not workspace-scoped, so this check is what
// stops a member of another workspace being stored there (audit F-15).
async function assertValidProxyManager({ workspaceId, managerId }) {
  const { data, error } = await supabaseAdmin
    .from('workspace_members')
    .select('id')
    .eq('id', managerId)
    .eq('workspace_id', workspaceId)
    .eq('role', 'admin')
    .eq('is_active', true)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new BusinessRuleError('proxy_managed_by must be an active admin member');
}

// Named on a proxy's page. Looked up here because the manager may since have been
// removed, and removed members are not in any list the client holds (audit F-12).
async function getProxyManager({ workspaceId, managerId }) {
  const { data, error } = await supabaseAdmin
    .from('workspace_members')
    .select('display_name, is_active, deleted_at')
    .eq('id', managerId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) return null;

  let status = data.is_active ? 'active' : 'inactive';
  if (data.deleted_at) status = 'removed';
  return { display_name: data.display_name, status };
}

// What one non-admin member may see about ANOTHER member: enough to know who
// is in the group, nothing personal (email, date of birth, country, timezone,
// bio, activity). Admins, and members looking at themselves, see everything
// they could before (admin_notes stay admin-only).
const PEER_VISIBLE_FIELDS = [
  'id', 'workspace_id', 'display_name', 'role', 'is_proxy', 'is_active',
  'relationship_to_head', 'invite_status', 'joined_at',
];
function toPeerView(member) {
  const out = {};
  for (const f of PEER_VISIBLE_FIELDS) if (member[f] !== undefined) out[f] = member[f];
  return out;
}

// Loads a member by id, but only as a member of this workspace.
//
// requireMembership proves the CALLER belongs to :workspaceId. It says nothing
// about :memberId, so every read or write keyed by a member id has to prove
// the target belongs to that workspace too (audit F-01, F-02). A foreign, a
// removed and an unknown id are all the same 404, so the response never
// confirms that someone else's id exists.
async function findMember({ workspaceId, memberId, select = '*' }) {
  const { data, error } = await supabaseAdmin
    .from('workspace_members')
    .select(select)
    .eq('id', memberId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Member not found');
  return data;
}

async function listMembers({ workspaceId, isAdmin, viewerMemberId, search, filterRole, filterProxy, sortQuery }) {
  let query = supabaseAdmin
    .from('workspace_members')
    .select('*, users:user_id(email, country_of_residence, timezone)')
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null);

  if (filterRole  !== undefined) query = query.eq('role', filterRole);
  if (filterProxy !== undefined) query = query.eq('is_proxy', filterProxy === 'true');
  // Search input escaped before embedding in the ILIKE pattern (shared
  // with search.service.js via utils/ilike.js).
  if (search) query = query.ilike('display_name', containsPattern(search));

  const { field: safeSort, ascending } = getSort(sortQuery, { allowed: ['display_name', 'joined_at'], defaultField: 'display_name' });
  query = query.order(safeSort, { ascending });

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const members = (data || []).map((m) => {
    const flat = { ...m, email: m.users?.email, country_of_residence: m.users?.country_of_residence, timezone: m.users?.timezone, users: undefined };
    if (!isAdmin) {
      if (m.id !== viewerMemberId) return toPeerView(flat);
      const { admin_notes, last_active_at, contribution_streak_months, ...limited } = flat;
      return limited;
    }
    return flat;
  });

  const { data: all, error: allErr } = await selectAll(() => supabaseAdmin
    .from('workspace_members').select('role, is_active, is_proxy, deleted_at')
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null));
  if (allErr) throw new Error(allErr.message);

  const meta = {
    total:        (all || []).length,
    admins_count: (all || []).filter((m) => m.role === 'admin' && !m.deleted_at).length,
    proxy_count:  (all || []).filter((m) => m.is_proxy && !m.deleted_at).length,
    active_count: (all || []).filter((m) => m.is_active && !m.deleted_at).length,
  };

  return { members, meta };
}

async function createMember({ workspaceId, data, actorCtx }) {
  if (data.proxy_managed_by) {
    await assertValidProxyManager({ workspaceId, managerId: data.proxy_managed_by });
  }

  const { data: member, error } = await supabaseAdmin
    .from('workspace_members')
    .insert({
      workspace_id:          workspaceId,
      display_name:          data.display_name,
      // No login, so always a proxy, managed by the admin adding them unless another is named.
      is_proxy:              true,
      proxy_managed_by:      data.proxy_managed_by      || actorCtx.actorMemberId,
      role:                  data.role,
      relationship_to_head:  data.relationship_to_head  || null,
      relationship_category: data.relationship_category,
      date_of_birth:         data.date_of_birth         || null,
      admin_notes:           data.admin_notes           || null,
    })
    .select()
    .single();

  if (error) throw memberWriteError(error, 'create');

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_CREATED, targetType: 'workspace_member', targetId: member.id, metadata: { display_name: member.display_name, is_proxy: member.is_proxy } });

  return member;
}

async function getMember({ workspaceId, memberId, isAdmin, viewerMemberId }) {
  const data = await findMember({ workspaceId, memberId, select: '*, users:user_id(email, country_of_residence, timezone, bio)' });

  const member = { ...data, email: data.users?.email, country_of_residence: data.users?.country_of_residence, timezone: data.users?.timezone, bio: data.users?.bio, users: undefined };
  if (!isAdmin && memberId !== viewerMemberId) return toPeerView(member);
  if (!isAdmin) delete member.admin_notes;
  if (member.proxy_managed_by) {
    member.proxy_manager = await getProxyManager({ workspaceId, managerId: member.proxy_managed_by });
  }

  return member;
}

const ADMIN_ONLY_FIELDS      = ['role', 'is_proxy', 'proxy_managed_by', 'is_active', 'admin_notes', 'relationship_category'];
const MEMBER_EDITABLE_FIELDS = ['display_name', 'relationship_to_head', 'date_of_birth'];

// Resource-level authorization (caller must be an admin OR the member
// being updated) is enforced at the route layer via requireSelfOrAdmin();
// this service only enforces field-level authorization.
async function updateMember({ workspaceId, memberId, data, isAdmin, actorMemberId, actorCtx }) {
  if (!isAdmin) {
    for (const field of ADMIN_ONLY_FIELDS) {
      if (data[field] !== undefined) throw new ForbiddenError(`Field '${field}' can only be edited by admins`);
    }
  }

  const current = await findMember({ workspaceId, memberId, select: '*, users:user_id(id)' });

  if (data.version && current.updated_at !== data.version) throw new ConflictError(STALE_RECORD_MESSAGE);

  if (isAdmin && (data.role !== undefined || data.is_proxy !== undefined)) {
    if ((data.is_proxy ?? current.is_proxy) && (data.role ?? current.role) === 'admin') {
      throw new BusinessRuleError('A proxy member has no login, so they cannot be an admin.');
    }
  }

  // The database would refuse this too, but with nothing the admin can act on (audit F-10).
  if (isAdmin && data.is_proxy === true && current.user_id) {
    throw new BusinessRuleError('This member has their own login, so they cannot be managed as a proxy.');
  }

  // Someone without a login is always a proxy with an admin looking after them.
  if (isAdmin && !current.user_id) {
    if (data.is_proxy === false) throw new BusinessRuleError('This member has no login, so they stay a proxy member.');
    if (data.role === 'admin') throw new BusinessRuleError('This member has no login, so they cannot be an admin.');
    if (data.proxy_managed_by === null) throw new BusinessRuleError('A proxy member needs an admin to manage them.');
  }

  const demoting     = data.role === 'member' && current.role === 'admin';
  // Deactivating an admin takes their powers away just as demoting does
  // (requireMembership requires is_active = true).
  const deactivating = data.is_active === false && current.role === 'admin' && current.is_active;
  const actionLabel  = demoting ? 'demote' : 'deactivate';

  if (isAdmin && (demoting || deactivating) && isUsableAdmin(current)) {
    await assertNotLastActiveAdmin({ workspaceId, memberId, actionLabel });
  }

  // Only a new reference is checked, so a proxy whose manager has since left
  // can still have other details edited. Non-admins cannot set this field.
  if (isAdmin && data.proxy_managed_by && data.proxy_managed_by !== current.proxy_managed_by) {
    if (data.proxy_managed_by === current.id) throw new BusinessRuleError('A member cannot manage themselves.');
    await assertValidProxyManager({ workspaceId, managerId: data.proxy_managed_by });
  }

  const allowedFields = isAdmin
    ? ['display_name', 'relationship_to_head', 'relationship_category', 'date_of_birth', 'role', 'is_proxy', 'proxy_managed_by', 'is_active', 'admin_notes']
    : MEMBER_EDITABLE_FIELDS;

  const updates = {};
  for (const field of allowedFields) {
    if (data[field] !== undefined && data[field] !== (current[field] ?? null)) updates[field] = data[field];
  }

  const { users: login, ...unchanged } = current;
  // The same rule as getMember: notes an admin keeps about someone are not sent back to them.
  const forCaller = (member) => {
    if (isAdmin) return member;
    const { admin_notes, ...visible } = member;
    return visible;
  };
  if (!Object.keys(updates).length) return forCaller(unchanged);

  // Version check, write and profile history happen in one database
  // transaction: two writers with the same version cannot both win (F-09),
  // and a change is never kept without its history (S-4).
  const { data: result, error } = await supabaseAdmin.rpc('update_member_with_history', {
    p_workspace_id:        workspaceId,
    p_member_id:           memberId,
    p_actor_member_id:     actorMemberId,
    p_change_source:       isAdmin ? 'admin' : 'member',
    p_updates:             updates,
    p_expected_updated_at: data.version ?? null,
  });

  if (error) throw memberWriteError(error, actionLabel);
  if (result.status === 'not_found') throw new NotFoundError('Member not found');
  if (result.status === 'conflict') throw new ConflictError(STALE_RECORD_MESSAGE);

  const authRelevantChanged = ['role', 'is_active', 'is_proxy', 'proxy_managed_by'].some((f) => updates[f] !== undefined);
  if (authRelevantChanged && login?.id) {
    await invalidateMembership(workspaceId, login.id);
  }

  const changed = { display_name: result.member.display_name };
  if (updates.role !== undefined) {
    await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_ROLE_CHANGED, targetType: 'workspace_member', targetId: memberId,
      metadata: { ...changed, previous_role: current.role, new_role: updates.role } });
  }
  if (updates.is_active !== undefined) {
    const action = updates.is_active ? AUDIT_ACTIONS.MEMBER_REACTIVATED : AUDIT_ACTIONS.MEMBER_DEACTIVATED;
    await audit.log({ ...actorCtx, action, targetType: 'workspace_member', targetId: memberId, metadata: changed });
  }

  return forCaller(result.member);
}

async function deleteMember({ workspaceId, memberId, force, workspaceName, actorCtx }) {
  const target = await findMember({ workspaceId, memberId, select: '*, users:user_id(id)' });

  if (target.role === 'admin' && target.is_active && isUsableAdmin(target)) {
    await assertNotLastActiveAdmin({ workspaceId, memberId, actionLabel: 'remove' });
  }

  const { count, error: countErr } = await supabaseAdmin
    .from('ledger_entries').select('*', { count: 'exact', head: true }).eq('contributor_id', memberId).in('status', PAID_STATUSES);
  if (countErr) throw new Error(countErr.message);
  const hasEntries = count > 0;
  const hardDelete = force === 'true';

  if (hasEntries && hardDelete) {
    throw new BusinessRuleError('Cannot hard-delete a member with confirmed (or resolved) ledger entries');
  }

  const members = supabaseAdmin.from('workspace_members');
  const write = hardDelete
    ? members.delete()
    : members.update({ deleted_at: new Date().toISOString(), is_active: false }).is('deleted_at', null);

  // Returning the row proves something was written. Nothing is notified or
  // audited as removed unless it really was (audit F-07).
  const { data: removed, error } = await write
    .eq('id', memberId).eq('workspace_id', workspaceId).select('id').maybeSingle();

  if (error) {
    if (error.code === '23503') {
      throw new ConflictError('This member has records linked to them, so they cannot be permanently deleted. Remove them instead: their history is kept.');
    }
    throw memberWriteError(error, 'remove');
  }
  if (!removed) throw new NotFoundError('Member not found');

  // A soft removal cancels unused invite links in the database; a hard delete does it here.
  if (hardDelete && target.users?.id) {
    const { error: linkErr } = await supabaseAdmin
      .from('invite_links').delete().eq('workspace_id', workspaceId).is('used_at', null);
    if (linkErr) logger.error('Failed to cancel invite links', { workspaceId, error: linkErr.message });
  }

  if (!hardDelete) {
    try {
      await notification.send({
        type:          'member_removed',
        workspaceId,
        recipientIds:  [memberId],
        // No reference: the member page is inside the workspace they just lost access to, so a
        // deep link would only land them on a screen they can no longer open.
        referenceType: null,
        referenceId:   null,
        variables:     { workspace: workspaceName || 'the workspace' },
      });
    } catch (notifErr) {
      logger.error('Failed to send member_removed notification', { memberId, error: notifErr.message });
    }
  }

  if (target.users?.id) {
    await invalidateMembership(workspaceId, target.users.id);
  }

  await audit.log({
    ...actorCtx, action: AUDIT_ACTIONS.MEMBER_REMOVED, targetType: 'workspace_member', targetId: memberId,
    // Name captured now, so the entry still says who was removed after the row is gone.
    metadata: { member_name: target.display_name, ...(hardDelete && { permanent: true }) },
  });
}

async function getProfileHistory({ workspaceId, memberId }) {
  await findMember({ workspaceId, memberId, select: 'id' });

  const { data, error } = await supabaseAdmin
    .from('member_profile_audit')
    .select('*, changed_by_member:workspace_members!changed_by(display_name)')
    .eq('workspace_member_id', memberId)
    .order('changed_at', { ascending: false });

  if (error) throw new Error(error.message);

  return (data || []).map((r) => ({
    ...r,
    changed_by_name: r.changed_by_member?.display_name,
    changed_by_member: undefined,
  }));
}

async function getContributionSummary({ workspaceId, memberId, timezone }) {
  await findMember({ workspaceId, memberId, select: 'id' });

  // Paged: PostgREST cuts a response off at 1,000 rows without saying so.
  const { data: ledger, error: ledgerErr } = await selectAll(() => supabaseAdmin
    .from('ledger_entries')
    .select('id, container_id, base_amount, status, confirmed_at, entry_type')
    .eq('workspace_id', workspaceId)
    .eq('contributor_id', memberId));
  if (ledgerErr) throw new Error(ledgerErr.message);

  const confirmed       = (ledger || []).filter((le) => PAID_STATUSES.includes(le.status));
  const containerIds    = [...new Set((ledger || []).map((le) => le.container_id))];
  // The day the latest payment was confirmed, as the workspace's calendar shows it.
  const lastConfirmedAt = confirmed.map((le) => le.confirmed_at).filter(Boolean).sort().pop();
  const lastContribDate = lastConfirmedAt ? todayInZone(timezone, new Date(lastConfirmedAt)) : null;

  // !inner: without it the workspace filter only blanks the embedded container
  // and still returns the participation row (and its target) to the caller.
  const { data: participations, error: participationErr } = await supabaseAdmin
    .from('container_participants')
    .select('id, container_id, containers!container_participants_container_id_fkey!inner(name, workspace_id), contributor_targets(target_amount, target_currency, is_current, cycle_id)')
    .eq('workspace_member_id', memberId)
    .eq('containers.workspace_id', workspaceId);
  if (participationErr) throw new Error(participationErr.message);

  const containers = (participations || []).map((p) => {
    const paidBase = sumCredits((ledger || []).filter((le) => le.container_id === p.container_id && PAID_STATUSES.includes(le.status)));
    const t        = (p.contributor_targets || []).find((ct) => ct.is_current && ct.cycle_id === null);
    const target   = toMoney(t?.target_amount);
    return { container_name: p.containers?.name, paid_base_amount: paidBase, target_amount: t?.target_amount, target_currency: t?.target_currency, status: t?.target_amount == null ? 'no_target' : compareMoney(paidBase, target) >= 0 ? 'paid' : 'pending' };
  });

  return {
    total_containers:          containerIds.length,
    total_confirmed_count:     confirmed.length,
    total_paid_base_currency:  sumCredits(confirmed),
    last_contribution_date:    lastContribDate,
    containers,
  };
}

// Delegates to services/engagement.service.js so this endpoint and
// background.workers.js's engagement-check worker share one batched
// (2-query, not O(2N)) implementation.
async function getMemberEngagement({ workspaceId, timezone }) {
  const { data: members, error } = await supabaseAdmin
    .from('workspace_members')
    .select('id, display_name, last_active_at')
    .eq('workspace_id', workspaceId)
    .eq('is_proxy', false)
    .is('deleted_at', null);

  if (error) throw new Error(error.message);

  return computeEngagement(members || [], { timezone });
}

module.exports = {
  listMembers,
  createMember,
  getMember,
  updateMember,
  deleteMember,
  getProfileHistory,
  getContributionSummary,
  getMemberEngagement,
};
