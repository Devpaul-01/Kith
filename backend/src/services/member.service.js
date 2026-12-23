// src/services/member.service.js
//
// Preserves all fail-closed guards, the last-admin guard, the
// auth-relevant-field cache invalidation, and the batched profile-audit
// insert.

const { supabaseAdmin }      = require('../config/supabase');
const { NotFoundError, BusinessRuleError, ForbiddenError } = require('../utils/errors');
const audit = require('./audit.service');
const notification = require('./notification.service');
const logger = require('../utils/logger');
const { computeEngagement } = require('./engagement.service');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { containsPattern } = require('../utils/ilike');
const { invalidateMembership } = require('./membership-cache.service');
const { getSort } = require('../utils/sorting');
const { PAID_STATUSES } = require('../constants/ledger-status');
const { toMoney, compareMoney } = require('../utils/money');
const { sumCredits } = require('../utils/ledger-math');

// Single source of truth for "would this change leave the workspace with
// zero active admins?" — used by every path that can remove an admin's
// ability to act as one: role -> 'member' demotion, is_active -> false
// deactivation, and self-removal via deleteMember.
//
// Bug this fixes: the role-demotion branch in updateMember already
// guarded against this, but is_active (also admin-only, also sufficient
// on its own to strip someone's admin powers — requireMembership filters
// on is_active = true) had no equivalent check anywhere. An admin could
// deactivate the only other admin, or the sole admin could deactivate
// themself, leaving a workspace with zero active admins and no code path
// to recover it (every admin-gated route, including this one, requires
// an active admin to pass requireAdmin). deleteMember's self-removal
// check is folded in here too so all three paths share one definition of
// "the last admin" instead of three independently-maintained queries.
//
// Counts OTHER active admins (excludes the member being changed), so it
// correctly allows an admin to demote/deactivate/remove themself when a
// different active admin still exists, and correctly blocks it when they
// don't — regardless of whether the acting admin is the target or not.
async function assertNotLastActiveAdmin({ workspaceId, memberId, actionLabel }) {
  const { data: otherAdmins, error } = await supabaseAdmin
    .from('workspace_members')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('role', 'admin')
    .eq('is_active', true)
    .is('deleted_at', null)
    .neq('id', memberId);

  if (error) throw new Error(error.message);

  if ((otherAdmins || []).length === 0) {
    throw new BusinessRuleError(
      `Cannot ${actionLabel} the last active admin. Promote another member to admin first.`
    );
  }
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

  const { data: all } = await supabaseAdmin
    .from('workspace_members').select('role, is_active, is_proxy, deleted_at').eq('workspace_id', workspaceId);

  const meta = {
    total:        (all || []).length,
    admins_count: (all || []).filter((m) => m.role === 'admin' && !m.deleted_at).length,
    proxy_count:  (all || []).filter((m) => m.is_proxy && !m.deleted_at).length,
    active_count: (all || []).filter((m) => m.is_active && !m.deleted_at).length,
  };

  return { members, meta };
}

async function createMember({ workspaceId, data, actorCtx }) {
  if (data.is_proxy && data.proxy_managed_by) {
    const { data: adminCheck } = await supabaseAdmin
      .from('workspace_members').select('id').eq('id', data.proxy_managed_by).eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true).maybeSingle();
    if (!adminCheck) throw new BusinessRuleError('proxy_managed_by must be an active admin member');
  }

  const { data: member, error } = await supabaseAdmin
    .from('workspace_members')
    .insert({
      workspace_id:          workspaceId,
      display_name:          data.display_name,
      is_proxy:              data.is_proxy,
      proxy_managed_by:      data.proxy_managed_by      || null,
      role:                  data.role,
      relationship_to_head:  data.relationship_to_head  || null,
      relationship_category: data.relationship_category,
      date_of_birth:         data.date_of_birth         || null,
      admin_notes:           data.admin_notes           || null,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_CREATED, targetType: 'workspace_member', targetId: member.id, metadata: { display_name: member.display_name, is_proxy: member.is_proxy } });

  return member;
}

async function getMember({ workspaceId, memberId, isAdmin, viewerMemberId }) {
  const data = await findMember({ workspaceId, memberId, select: '*, users:user_id(email, country_of_residence, timezone, bio)' });

  const member = { ...data, email: data.users?.email, country_of_residence: data.users?.country_of_residence, timezone: data.users?.timezone, bio: data.users?.bio, users: undefined };
  if (!isAdmin && memberId !== viewerMemberId) return toPeerView(member);
  if (!isAdmin) delete member.admin_notes;

  return member;
}

const ADMIN_ONLY_FIELDS      = ['role', 'is_proxy', 'proxy_managed_by', 'is_active', 'admin_notes', 'relationship_category'];
const MEMBER_EDITABLE_FIELDS = ['display_name', 'relationship_to_head', 'date_of_birth'];

// Resource-level authorization (caller must be an admin OR the member
// being updated) is enforced at the route layer via requireSelfOrAdmin();
// this service only enforces field-level authorization.
async function updateMember({ workspaceId, memberId, data, isAdmin, actorMemberId }) {
  if (!isAdmin) {
    for (const field of ADMIN_ONLY_FIELDS) {
      if (data[field] !== undefined) throw new ForbiddenError(`Field '${field}' can only be edited by admins`);
    }
  }

  const { data: current, error: fetchErr } = await supabaseAdmin
    .from('workspace_members').select('*, users:user_id(id)').eq('id', memberId).eq('workspace_id', workspaceId).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!current) throw new NotFoundError('Member not found');

  if (data.version && current.updated_at !== data.version) {
    throw new BusinessRuleError('Record was modified by another request. Please refresh and try again.');
  }

  if (isAdmin && data.role === 'member' && current.role === 'admin') {
    await assertNotLastActiveAdmin({ workspaceId, memberId, actionLabel: 'demote' });
  }

  // Deactivating an admin is functionally equivalent to removing their
  // admin powers (requireMembership requires is_active = true), so it
  // needs the same guard as the role demotion above — this was
  // previously unguarded entirely.
  if (isAdmin && data.is_active === false && current.role === 'admin' && current.is_active) {
    await assertNotLastActiveAdmin({ workspaceId, memberId, actionLabel: 'deactivate' });
  }

  if (data.proxy_managed_by) {
    const { data: adminCheck } = await supabaseAdmin
      .from('workspace_members').select('id').eq('id', data.proxy_managed_by).eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true).maybeSingle();
    if (!adminCheck) throw new BusinessRuleError('proxy_managed_by must be an active admin');
  }

  const allowedFields = isAdmin
    ? ['display_name', 'relationship_to_head', 'relationship_category', 'date_of_birth', 'role', 'is_proxy', 'proxy_managed_by', 'is_active', 'admin_notes']
    : MEMBER_EDITABLE_FIELDS;

  const updates = {};
  const auditRows = [];
  for (const field of allowedFields) {
    if (data[field] !== undefined) {
      updates[field] = data[field];
      if (String(current[field]) !== String(data[field])) {
        auditRows.push({
          workspace_member_id: memberId,
          changed_by:          actorMemberId,
          field_name:          field,
          old_value:           current[field] != null ? String(current[field]) : null,
          new_value:           data[field]    != null ? String(data[field])    : null,
          change_source:       isAdmin ? 'admin' : 'member',
        });
      }
    }
  }

  if (!Object.keys(updates).length) return current;

  updates.updated_at = new Date().toISOString();
  const { data: member, error } = await supabaseAdmin.from('workspace_members').update(updates).eq('id', memberId).select().single();
  if (error) throw new Error(error.message);

  if (auditRows.length) {
    const { error: auditErr } = await supabaseAdmin.from('member_profile_audit').insert(auditRows);
    if (auditErr) {
      logger.error('Failed to write member_profile_audit rows', { memberId, error: auditErr.message });
    }
  }

  const authRelevantChanged = ['role', 'is_active', 'is_proxy', 'proxy_managed_by'].some((f) => updates[f] !== undefined);
  if (authRelevantChanged && current.users?.id) {
    await invalidateMembership(workspaceId, current.users.id);
  }

  return member;
}

async function deleteMember({ workspaceId, memberId, force, workspaceName, actorCtx }) {
  const { data: target, error: fetchErr } = await supabaseAdmin
    .from('workspace_members').select('*, users:user_id(id)').eq('id', memberId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!target) throw new NotFoundError('Member not found');

  if (target.role === 'admin' && target.is_active) {
    await assertNotLastActiveAdmin({ workspaceId, memberId, actionLabel: 'remove' });
  }

  const { count, error: countErr } = await supabaseAdmin
    .from('ledger_entries').select('*', { count: 'exact', head: true }).eq('contributor_id', memberId).in('status', PAID_STATUSES);
  if (countErr) throw new Error(countErr.message);
  const hasEntries = count > 0;

  let hardDeleted = false;

  if (hasEntries && force === 'true') {
    throw new BusinessRuleError('Cannot hard-delete a member with confirmed (or resolved) ledger entries');
  } else if (!hasEntries && force === 'true') {
    await supabaseAdmin.from('workspace_members').delete().eq('id', memberId);
    hardDeleted = true;
  } else {
    await supabaseAdmin.from('workspace_members').update({ deleted_at: new Date().toISOString(), is_active: false }).eq('id', memberId);
  }

  if (!hardDeleted) {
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

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.MEMBER_REMOVED, targetType: 'workspace_member', targetId: memberId });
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

async function getContributionSummary({ workspaceId, memberId }) {
  await findMember({ workspaceId, memberId, select: 'id' });

  const { data: ledger, error: ledgerErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('id, container_id, base_amount, status, confirmed_at, entry_type')
    .eq('workspace_id', workspaceId)
    .eq('contributor_id', memberId);
  if (ledgerErr) throw new Error(ledgerErr.message);

  const confirmed       = (ledger || []).filter((le) => PAID_STATUSES.includes(le.status));
  const containerIds    = [...new Set((ledger || []).map((le) => le.container_id))];
  const lastContribDate = confirmed.length ? confirmed.map((le) => le.confirmed_at).sort().pop()?.split('T')[0] : null;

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
    return { container_name: p.containers?.name, paid_base_amount: paidBase, target_amount: t?.target_amount, target_currency: t?.target_currency, status: compareMoney(paidBase, target) >= 0 ? 'paid' : 'pending' };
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
async function getMemberEngagement({ workspaceId }) {
  const { data: members, error } = await supabaseAdmin
    .from('workspace_members')
    .select('id, display_name, last_active_at')
    .eq('workspace_id', workspaceId)
    .eq('is_proxy', false)
    .is('deleted_at', null);

  if (error) throw new Error(error.message);

  return computeEngagement(members || []);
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
