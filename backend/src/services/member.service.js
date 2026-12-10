// src/services/member.service.js
//
// Preserves all fail-closed guards, the last-admin guard, the
// auth-relevant-field cache invalidation, and the batched profile-audit
// insert.

const { supabaseAdmin }      = require('../config/supabase');
const { AppError, NotFoundError, BusinessRuleError, ForbiddenError, ValidationError, ConflictError } = require('../utils/errors');
const { z } = require('zod');
const {
  memberCreationDataSchema, memberCreationContextSchema,
  memberCreationStateSchema, buildMemberCreationState,
} = require('../validators/member-creation.validator');
const {
  MEMBER_UPDATE_FIELDS, memberUpdateCallerSchema, memberUpdateContextSchema, memberUpdateReadRowSchema,
  memberUpdateChangesSchema, memberUpdateResultSchema, memberUpdateRowSchema, memberUpdateChanges,
} = require('../validators/member-update.validator');
const {
  memberDeletionCallerSchema, memberDeletionContextSchema, memberDeletionReadRowSchema, memberDeletionUpdatedRowSchema,
  memberDeletionResultSchema, reviewedMemberDeletionSchema,
} = require('../validators/member-deletion.validator');
const audit = require('./audit.service');
const notification = require('./notification.service');
const logger = require('../utils/logger');
const { computeEngagement } = require('./engagement.service');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { containsPattern } = require('../utils/ilike');
const { invalidateMembership } = require('./membership-cache.service');
const { getSort } = require('../utils/sorting');
const { PAID_STATUSES } = require('../constants/ledger-status');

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

const MEMBER_DIRECTORY_COLUMNS = 'id, display_name, role, is_proxy, proxy_managed_by, relationship_to_head, relationship_category, is_active, joined_at, updated_at';

async function listMembers({ workspaceId, isAdmin, search, filterRole, filterProxy, filterActive, sortQuery = {}, pagination }) {
  let query = supabaseAdmin
    .from('workspace_members')
    .select(
      pagination ? MEMBER_DIRECTORY_COLUMNS : '*, users:user_id(email, country_of_residence, timezone)',
      pagination ? { count: 'exact' } : undefined
    )
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null);

  if (filterRole  !== undefined) query = query.eq('role', filterRole);
  if (filterProxy !== undefined) query = query.eq('is_proxy', filterProxy === true || filterProxy === 'true');
  if (filterActive !== undefined) query = query.eq('is_active', filterActive === true || filterActive === 'true');
  // Search input escaped before embedding in the ILIKE pattern (shared
  // with search.service.js via utils/ilike.js).
  if (search) query = query.ilike('display_name', containsPattern(search));

  const { field: safeSort, ascending } = getSort(sortQuery, { allowed: ['display_name', 'joined_at'], defaultField: 'display_name' });
  query = query.order(safeSort, { ascending });

  if (pagination) {
    query = query.order('id', { ascending: true })
      .range(pagination.offset, pagination.offset + pagination.perPage - 1);
  }
  const { data, error, count } = await query;
  if (error || !Array.isArray(data)
      || (pagination && (!Number.isSafeInteger(count) || count < 0))) {
    throw new AppError('Members are unavailable. Please try again.', 503, 'MEMBERS_UNAVAILABLE');
  }
  // Paginated directory reads do not fetch profiles or the legacy unfiltered
  // metadata totals. Their exact count covers only the requested filters.
  if (pagination) return { members: data, count };

  const members = data.map((m) => {
    const flat = { ...m, email: m.users?.email, country_of_residence: m.users?.country_of_residence, timezone: m.users?.timezone, users: undefined };
    if (!isAdmin) {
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

const memberCreationCallerSchema = z.object({
  workspaceId: z.string().uuid(), callerId: z.string().uuid(),
  userId: z.string().uuid(), isAdmin: z.boolean(),
}).strict();
const reviewedMemberCreationSchema = z.object({
  userId: z.string().uuid(), isAdmin: z.boolean(),
  expected: memberCreationContextSchema, memberId: z.string().uuid(),
}).strict();
const memberCreationWorkspaceSchema = z.object({
  id: z.string().uuid(), name: memberCreationContextSchema.shape.workspace_name,
  updated_at: z.string().datetime({ offset: true }),
  deleted_at: z.string().datetime({ offset: true }).nullable(),
});
const memberCreationActorSchema = z.object({
  id: z.string().uuid(), workspace_id: z.string().uuid(), user_id: z.string().uuid(),
  role: z.enum(['member', 'admin']), is_active: z.boolean(), is_proxy: z.boolean(),
  deleted_at: z.string().datetime({ offset: true }).nullable(),
});
const memberCreationTimestampsSchema = z.object({
  joined_at: z.string().max(35).datetime({ offset: true }),
  created_at: z.string().max(35).datetime({ offset: true }),
  updated_at: z.string().max(35).datetime({ offset: true }),
});
const memberCreationUnavailable = () => new AppError(
  'Member creation is unavailable. Please try again.', 503, 'MEMBER_CREATION_UNAVAILABLE',
);

async function memberCreationOperation(operation) {
  let response;
  try { response = await operation(); } catch { throw memberCreationUnavailable(); }
  if (!response || typeof response !== 'object' || Array.isArray(response)
      || !Object.hasOwn(response, 'data') || !Object.hasOwn(response, 'error')) {
    throw memberCreationUnavailable();
  }
  return response;
}

async function readMemberCreationRow(operation) {
  const response = await memberCreationOperation(operation);
  if (response.error !== null || (response.data !== null
      && (typeof response.data !== 'object' || Array.isArray(response.data)))) {
    throw memberCreationUnavailable();
  }
  return response.data;
}

/** Freshly scoped eligibility for reviewed creation; agent handlers never query. */
async function getMemberCreationContext({ workspaceId, callerId, userId, isAdmin }) {
  if (!memberCreationCallerSchema.safeParse({ workspaceId, callerId, userId, isAdmin }).success) {
    throw new ValidationError('Invalid member creation context');
  }
  if (!isAdmin) throw new ForbiddenError('Only workspace admins can create members');

  const workspaceRaw = await readMemberCreationRow(() => supabaseAdmin.from('workspaces')
    .select('id, name, updated_at, deleted_at').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!workspaceRaw) throw new NotFoundError('Workspace not found');
  const workspace = memberCreationWorkspaceSchema.safeParse(workspaceRaw);
  if (!workspace.success || workspace.data.id !== workspaceId) throw memberCreationUnavailable();
  if (workspace.data.deleted_at !== null) throw new NotFoundError('Workspace not found');

  const actorRaw = await readMemberCreationRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active admin membership required');
  const actor = memberCreationActorSchema.safeParse(actorRaw);
  if (!actor.success) throw memberCreationUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || actor.data.role !== 'admin' || !actor.data.is_active || actor.data.is_proxy || actor.data.deleted_at !== null) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }

  return memberCreationContextSchema.parse({
    workspace_id: workspaceId, workspace_name: workspace.data.name, workspace_updated_at: workspace.data.updated_at,
    actor_member_id: callerId, member_role: actor.data.role,
  });
}

async function createReviewedMember({ workspaceId, data, actorCtx, reviewedCreation }) {
  const reviewed = reviewedMemberCreationSchema.safeParse(reviewedCreation);
  const approved = memberCreationDataSchema.safeParse(data);
  const callerId = actorCtx?.actorMemberId;
  if (!reviewed.success || !approved.success || !memberCreationCallerSchema.safeParse({
    workspaceId, callerId, userId: reviewed.data?.userId, isAdmin: reviewed.data?.isAdmin,
  }).success) throw new ValidationError('Invalid reviewed member creation');
  if (!reviewed.data.isAdmin) throw new ForbiddenError('Only workspace admins can create members');
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.actor_member_id !== callerId) {
    throw new ForbiddenError('Member creation must use the reviewed workspace and admin');
  }

  let current;
  try {
    current = await getMemberCreationContext({ workspaceId, callerId,
      userId: reviewed.data.userId, isAdmin: reviewed.data.isAdmin });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN'].includes(err.code)) {
      throw new ConflictError('The reviewed member creation is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new ConflictError('The workspace or creation eligibility changed since review');
  }

  const state = buildMemberCreationState({ data: approved.data, workspaceId,
    memberId: reviewed.data.memberId, actorMemberId: callerId });
  const { member_id: memberId, ...values } = state;
  const createdAt = new Date().toISOString();
  // The proposal owns this PK. A duplicate or uncertain insert cannot become
  // another new member, and no repair/replay path repeats its side effects.
  const response = await memberCreationOperation(() => supabaseAdmin.from('workspace_members')
    .insert({ id: memberId, ...values, joined_at: createdAt, created_at: createdAt, updated_at: createdAt })
    .select().single());
  if (response.error !== null || !response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
    throw memberCreationUnavailable();
  }
  const raw = response.data;
  const actual = memberCreationStateSchema.safeParse(Object.fromEntries(
    Object.keys(memberCreationStateSchema.shape).map((field) => [field, field === 'member_id' ? raw.id : raw[field]]),
  ));
  const timestamps = memberCreationTimestampsSchema.safeParse(raw);
  if (!actual.success || JSON.stringify(actual.data) !== JSON.stringify(state) || !timestamps.success
      || Object.values(timestamps.data).some((value) => Date.parse(value) !== Date.parse(createdAt))) {
    throw memberCreationUnavailable();
  }

  try {
    await audit.log({
      ...actorCtx, workspaceId, actorUserId: reviewed.data.userId, actorMemberId: callerId, required: true,
      action: AUDIT_ACTIONS.MEMBER_CREATED, targetType: 'workspace_member', targetId: memberId,
      metadata: { display_name: state.display_name, is_proxy: state.is_proxy },
    });
    if (state.is_proxy) {
      const proxyAction = {
        id: memberId, workspace_id: workspaceId, proxy_member_id: memberId,
        managed_by_id: callerId, action_type: AUDIT_ACTIONS.MEMBER_CREATED, target_id: memberId,
        action_details: { display_name: state.display_name, agent_initiated: true, proposal_id: memberId },
        created_at: createdAt,
      };
      const proxyResponse = await memberCreationOperation(() => supabaseAdmin.from('proxy_actions')
        .insert(proxyAction).select('id').single());
      if (proxyResponse.error !== null || !proxyResponse.data
          || Array.isArray(proxyResponse.data) || proxyResponse.data.id !== memberId) {
        throw memberCreationUnavailable();
      }
    }
  } catch {
    // A member may already exist. Even a downstream ConflictError must not
    // tell the approval layer that retrying a new action is safe.
    throw memberCreationUnavailable();
  }
  return raw;
}

async function createMember({ workspaceId, data, actorCtx, reviewedCreation }) {
  if (reviewedCreation !== undefined) {
    return createReviewedMember({ workspaceId, data, actorCtx, reviewedCreation });
  }
  // Existing HTTP callers retain their route-gated validation and defaults.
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

async function getActiveMembership({ workspaceId, userId }) {
  const { data, error } = await supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, workspaces!inner(id)')
    .eq('workspace_id', workspaceId).eq('user_id', userId).eq('is_active', true)
    .is('deleted_at', null).is('workspaces.deleted_at', null).maybeSingle();
  if (error) throw new AppError('Members are unavailable. Please try again.', 503, 'MEMBERS_UNAVAILABLE');
  if (!data) throw new NotFoundError('Workspace not found');
  const { workspaces, ...member } = data;
  return member;
}

async function getMember({ workspaceId, memberId, isAdmin, metadataOnly = false }) {
  const { data, error } = await supabaseAdmin
    .from('workspace_members')
    .select(metadataOnly ? MEMBER_DIRECTORY_COLUMNS : '*, users:user_id(email, country_of_residence, timezone, bio)')
    .eq('id', memberId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw new AppError('Members are unavailable. Please try again.', 503, 'MEMBERS_UNAVAILABLE');
  if (!data) throw new NotFoundError('Member not found');
  if (metadataOnly) return data;

  const member = { ...data, email: data.users?.email, country_of_residence: data.users?.country_of_residence, timezone: data.users?.timezone, bio: data.users?.bio, users: undefined };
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

const memberUpdateUnavailable = () => new AppError('Member update information is unavailable. Please try again.', 503, 'MEMBER_UPDATE_UNAVAILABLE');
const MEMBER_UPDATE_READ_COLUMNS = 'id, workspace_id, user_id, display_name, relationship_to_head, relationship_category, date_of_birth, admin_notes, role, is_proxy, is_active, updated_at, deleted_at';

/** Fresh admin authority and the editable snapshot of one explicitly selected active member. */
async function getMemberUpdateContext({ workspaceId, memberId, callerId, userId }) {
  if (!memberUpdateCallerSchema.safeParse({ workspaceId, memberId, callerId, userId }).success) {
    throw new ValidationError('Invalid member update context');
  }
  const read = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw memberUpdateUnavailable(); }
    if (!response || typeof response !== 'object' || response.error || !Object.hasOwn(response, 'data')
        || (response.data !== null && (typeof response.data !== 'object' || Array.isArray(response.data)))) {
      throw memberUpdateUnavailable();
    }
    return response.data;
  };
  const actorRaw = await read(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active admin membership required');
  const actor = memberCreationActorSchema.safeParse(actorRaw);
  if (!actor.success) throw memberUpdateUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || actor.data.role !== 'admin' || !actor.data.is_active || actor.data.is_proxy || actor.data.deleted_at !== null) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }
  const row = await read(() => supabaseAdmin.from('workspace_members').select(MEMBER_UPDATE_READ_COLUMNS)
    .eq('id', memberId).eq('workspace_id', workspaceId).eq('is_active', true).is('deleted_at', null).maybeSingle());
  if (!row) throw new NotFoundError('Member not found');
  const parsed = memberUpdateReadRowSchema.safeParse(row);
  if (!parsed.success || parsed.data.id !== memberId || parsed.data.workspace_id !== workspaceId) throw memberUpdateUnavailable();
  const { id, workspace_id: _workspaceId, user_id: linkedUser, is_active: _active, deleted_at: _deleted, ...fields } = parsed.data;
  const selected = memberUpdateContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    member: { member_id: id, ...fields, relationship_category: fields.relationship_category ?? 'other', has_linked_account: linkedUser !== null },
  });
  if (!selected.success) throw memberUpdateUnavailable();
  return selected.data;
}

/**
 * Applies exactly the reviewed metadata changes to exactly the reviewed member
 * version with one conditional update. Zero matched rows prove nothing was
 * written (stale); any error, unverifiable result or failed audit afterwards is
 * uncertain and is never retried.
 */
async function updateReviewedMember({ workspaceId, memberId, expected, changes, actorCtx, proposalId, now = new Date() }) {
  const reviewed = memberUpdateContextSchema.safeParse(expected);
  const requested = memberUpdateChangesSchema.safeParse(changes);
  const invalid = () => new ValidationError('Valid reviewed member update details are required');
  if (!reviewed.success || !requested.success || reviewed.data.workspace_id !== workspaceId
      || reviewed.data.member.member_id !== memberId || actorCtx?.actorMemberId !== reviewed.data.actor_member_id) throw invalid();
  let expectedChanges;
  try { expectedChanges = memberUpdateChanges(reviewed.data, requested.data); } catch { throw invalid(); }
  if (JSON.stringify(expectedChanges) !== JSON.stringify(requested.data)) throw invalid();

  const current = reviewed.data.member;
  const changedFields = MEMBER_UPDATE_FIELDS.filter((field) => expectedChanges[field] !== undefined);
  let response;
  try {
    response = await supabaseAdmin.from('workspace_members')
      .update({ ...expectedChanges, updated_at: now.toISOString() })
      .eq('id', memberId).eq('workspace_id', workspaceId).eq('is_active', true)
      .eq('updated_at', current.updated_at).is('deleted_at', null)
      .select(['id', 'is_active', 'updated_at', ...changedFields].join(', ')).maybeSingle();
  } catch { throw memberUpdateUnavailable(); }
  if (response && response.error === null && response.data === null) {
    throw new ConflictError('The member changed and can no longer be updated');
  }
  const row = memberUpdateRowSchema.safeParse(response?.error === null ? response.data : undefined);
  if (!row.success || row.data.id !== memberId
      || !changedFields.every((field) => JSON.stringify(row.data[field] ?? null) === JSON.stringify(expectedChanges[field]))) {
    throw memberUpdateUnavailable();
  }

  try {
    await audit.log({ ...actorCtx, workspaceId, action: AUDIT_ACTIONS.MEMBER_UPDATED, targetType: 'workspace_member',
      targetId: memberId, required: true, metadata: { fields: changedFields, agent_initiated: true, proposal_id: proposalId } });
    const profileRows = changedFields.map((field) => ({
      workspace_member_id: memberId, changed_by: reviewed.data.actor_member_id, field_name: field,
      old_value: current[field] != null ? String(current[field]) : null,
      new_value: expectedChanges[field] != null ? String(expectedChanges[field]) : null,
      change_source: 'admin',
    }));
    const history = await supabaseAdmin.from('member_profile_audit').insert(profileRows).select('id');
    if (!history || history.error !== null || !Array.isArray(history.data) || history.data.length !== profileRows.length) {
      throw memberUpdateUnavailable();
    }
  } catch { throw memberUpdateUnavailable(); }

  const result = memberUpdateResultSchema.safeParse({ member_id: row.data.id, changes: expectedChanges, updated_at: row.data.updated_at });
  if (!result.success) throw memberUpdateUnavailable();
  return result.data;
}

async function deleteMember({ workspaceId, memberId, callerMemberId, force, workspaceName, actorCtx }) {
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
        referenceType: 'member',
        referenceId:   memberId,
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

const memberDeletionUnavailable = () => new AppError('Member removal is unavailable. Please try again.', 503, 'MEMBER_DELETION_UNAVAILABLE');
const MEMBER_DELETION_UNSETTLED_STATUSES = Object.freeze(['pending', 'proof_uploaded', 'disputed']);
const MEMBER_DELETION_OPEN_TASK_STATUSES = Object.freeze(['pending', 'in_progress', 'overdue']);

/**
 * Fresh admin authority, eligibility and server-counted effects for removing one explicitly selected member with
 * the ordinary route's soft delete. The acting admin can never be the target, and the last-active-admin
 * protection (the same definition as assertNotLastActiveAdmin) is read last, closest to the write.
 */
async function getMemberDeletionContext({ workspaceId, memberId, callerId, userId }) {
  if (!memberDeletionCallerSchema.safeParse({ workspaceId, memberId, callerId, userId }).success) {
    throw new ValidationError('Invalid member removal context');
  }
  const read = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw memberDeletionUnavailable(); }
    if (!response || typeof response !== 'object' || response.error || !Object.hasOwn(response, 'data')
        || (response.data !== null && (typeof response.data !== 'object' || Array.isArray(response.data)))) {
      throw memberDeletionUnavailable();
    }
    return response.data;
  };
  const countOf = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw memberDeletionUnavailable(); }
    if (!response || typeof response !== 'object' || response.error || !Number.isSafeInteger(response.count) || response.count < 0) {
      throw memberDeletionUnavailable();
    }
    return response.count;
  };
  const actor = await read(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actor) throw new ForbiddenError('Active workspace admin membership required');
  if (actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }
  if (memberId === callerId) {
    throw new BusinessRuleError('You cannot remove yourself through the agent. Ask another admin to remove you.');
  }
  const raw = await read(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, display_name, is_proxy, is_active, updated_at, deleted_at')
    .eq('id', memberId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (raw === null) throw new NotFoundError('Member not found');
  const row = memberDeletionReadRowSchema.safeParse(raw);
  if (!row.success || row.data.id !== memberId || row.data.workspace_id !== workspaceId) throw memberDeletionUnavailable();
  const participations = await countOf(() => supabaseAdmin.from('container_participants')
    .select('id', { count: 'exact', head: true }).eq('workspace_member_id', memberId));
  const openTasks = await countOf(() => supabaseAdmin.from('container_tasks')
    .select('id', { count: 'exact', head: true }).eq('assigned_to', memberId).is('deleted_at', null).in('status', MEMBER_DELETION_OPEN_TASK_STATUSES));
  const unsettled = await countOf(() => supabaseAdmin.from('ledger_entries')
    .select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('contributor_id', memberId)
    .in('status', MEMBER_DELETION_UNSETTLED_STATUSES));
  const paid = await countOf(() => supabaseAdmin.from('ledger_entries')
    .select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('contributor_id', memberId).in('status', PAID_STATUSES));
  const managedProxies = await countOf(() => supabaseAdmin.from('workspace_members')
    .select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('proxy_managed_by', memberId).is('deleted_at', null));
  const otherAdmins = await countOf(() => supabaseAdmin.from('workspace_members')
    .select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true)
    .is('deleted_at', null).neq('id', memberId));
  if (row.data.role === 'admin' && row.data.is_active && otherAdmins === 0) {
    throw new BusinessRuleError('Cannot remove the last active admin. Promote another member to admin first.');
  }
  const selected = memberDeletionContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    member: { member_id: row.data.id, display_name: row.data.display_name, role: row.data.role, is_proxy: row.data.is_proxy,
      is_active: row.data.is_active, has_linked_account: row.data.user_id !== null, updated_at: row.data.updated_at },
    effects: { other_active_admin_count: otherAdmins, participation_count: participations, open_task_count: openTasks,
      unsettled_entry_count: unsettled, paid_entry_count: paid, managed_proxy_count: managedProxies },
  });
  if (!selected.success) throw memberDeletionUnavailable();
  return selected.data;
}

/**
 * Soft-deletes exactly the reviewed member version with one conditional update (deleted_at and is_active only;
 * never a hard delete). The whole context, including the last-admin protection, is re-read just before the write,
 * so any change makes the proposal stale. Zero matched rows prove nothing was written; any error, unverifiable
 * result or failed required audit is uncertain and is never retried. The notification and the membership-cache
 * invalidation are best-effort follow-ups after the certified change and the receipt never claims delivery.
 */
async function deleteReviewedMember({ workspaceId, memberId, expected, actorCtx, proposalId, workspaceName, now = new Date() }) {
  const reviewed = reviewedMemberDeletionSchema.safeParse({ userId: actorCtx?.actorUserId, proposalId, expected, parameters: { member_id: memberId } });
  if (!reviewed.success || reviewed.data.expected.workspace_id !== workspaceId || actorCtx?.workspaceId !== workspaceId
      || reviewed.data.expected.member.member_id !== memberId || reviewed.data.expected.actor_member_id !== actorCtx?.actorMemberId) {
    throw new ValidationError('Valid reviewed member removal details are required');
  }
  const { expected: context, userId } = reviewed.data;
  let current;
  try {
    current = await getMemberDeletionContext({ workspaceId, memberId, callerId: context.actor_member_id, userId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed member removal is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(context)) throw new ConflictError('The member or its effects changed since review');

  const deletedAt = now.toISOString();
  const before = context.member;
  let response;
  try {
    response = await supabaseAdmin.from('workspace_members')
      .update({ deleted_at: deletedAt, is_active: false })
      .eq('id', memberId).eq('workspace_id', workspaceId).eq('role', before.role).eq('is_proxy', before.is_proxy)
      .eq('is_active', before.is_active).eq('updated_at', before.updated_at).is('deleted_at', null)
      .select('id, workspace_id, user_id, role, is_active, deleted_at, updated_at').maybeSingle();
  } catch { throw memberDeletionUnavailable(); }
  if (response && response.error === null && response.data === null) {
    throw new ConflictError('The member changed and can no longer be removed');
  }
  const updated = memberDeletionUpdatedRowSchema.safeParse(response && response.error === null ? response.data : undefined);
  if (!updated.success || updated.data.id !== memberId || updated.data.workspace_id !== workspaceId || updated.data.role !== before.role
      || (updated.data.user_id !== null) !== before.has_linked_account
      || Date.parse(updated.data.deleted_at) !== Date.parse(deletedAt)
      || !(Date.parse(updated.data.updated_at) > Date.parse(before.updated_at))) {
    throw memberDeletionUnavailable();
  }
  try {
    await audit.log({ ...actorCtx, workspaceId, action: AUDIT_ACTIONS.MEMBER_REMOVED, targetType: 'workspace_member',
      targetId: memberId, required: true,
      metadata: { agent_initiated: true, proposal_id: proposalId, deletion: 'soft', previous_role: before.role,
        previous_is_active: before.is_active, participation_count: context.effects.participation_count,
        open_task_count: context.effects.open_task_count, unsettled_entry_count: context.effects.unsettled_entry_count,
        paid_entry_count: context.effects.paid_entry_count, managed_proxy_count: context.effects.managed_proxy_count } });
  } catch { throw memberDeletionUnavailable(); }

  // Best-effort follow-ups: a failure here never changes the certified result.
  if (updated.data.user_id !== null) {
    try {
      await notification.send({ type: 'member_removed', workspaceId, recipientIds: [memberId], referenceType: 'member', referenceId: memberId,
        variables: { workspace: workspaceName || 'the workspace' } });
    } catch (err) {
      logger.error('Failed to send member_removed notification for agent member removal', { memberId, proposalId, error: err?.message });
    }
  }
  try {
    await invalidateMembership(workspaceId, updated.data.user_id);
  } catch (err) {
    logger.error('Failed to invalidate membership after agent member removal', { memberId, proposalId, error: err?.message });
  }
  const result = memberDeletionResultSchema.safeParse({ member_id: updated.data.id, is_active: false, deleted_at: updated.data.deleted_at,
    updated_at: updated.data.updated_at, membership_cache: 'invalidation_requested' });
  if (!result.success) throw memberDeletionUnavailable();
  return result.data;
}

async function getProfileHistory({ memberId }) {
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
  const { data: ledger, error: ledgerError } = await supabaseAdmin
    .from('ledger_entries')
    .select('id, container_id, base_amount, status, confirmed_at')
    .eq('contributor_id', memberId)
    .eq('workspace_id', workspaceId);

  if (ledgerError || !Array.isArray(ledger)) {
    throw new AppError('Member contribution summary is unavailable. Please try again.', 503, 'MEMBER_SUMMARY_UNAVAILABLE');
  }

  const confirmed       = (ledger || []).filter((le) => PAID_STATUSES.includes(le.status));
  const containerIds    = [...new Set((ledger || []).map((le) => le.container_id))];
  const lastContribDate = confirmed.length ? confirmed.map((le) => le.confirmed_at).sort().pop()?.split('T')[0] : null;

  const { data: participations, error: participationError } = await supabaseAdmin
    .from('container_participants')
    .select('id, container_id, containers!container_participants_container_id_fkey!inner(name, workspace_id), contributor_targets(target_amount, target_currency, is_current, cycle_id)')
    .eq('workspace_member_id', memberId)
    .eq('containers.workspace_id', workspaceId);

  if (participationError || !Array.isArray(participations)) {
    throw new AppError('Member contribution summary is unavailable. Please try again.', 503, 'MEMBER_SUMMARY_UNAVAILABLE');
  }

  const containers = (participations || []).map((p) => {
    const paidBase = (ledger || []).filter((le) => le.container_id === p.container_id && PAID_STATUSES.includes(le.status)).reduce((s, le) => s + parseFloat(le.base_amount || 0), 0);
    const t        = (p.contributor_targets || []).find((ct) => ct.is_current && ct.cycle_id === null);
    const target   = parseFloat(t?.target_amount || 0);
    return { container_name: p.containers?.name, paid_base_amount: paidBase, target_amount: t?.target_amount, target_currency: t?.target_currency, status: paidBase >= target ? 'paid' : 'pending' };
  });

  return {
    total_containers:          containerIds.length,
    total_confirmed_count:     confirmed.length,
    total_paid_base_currency:  confirmed.reduce((s, le) => s + parseFloat(le.base_amount || 0), 0),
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

  if (error || !Array.isArray(members)) {
    throw new AppError('Member engagement is unavailable. Please try again.', 503, 'ENGAGEMENT_UNAVAILABLE');
  }

  return computeEngagement(members, { workspaceId });
}

module.exports = {
  getActiveMembership,
  listMembers,
  getMemberCreationContext,
  createMember,
  getMember,
  updateMember,
  getMemberUpdateContext,
  updateReviewedMember,
  deleteMember,
  getMemberDeletionContext,
  deleteReviewedMember,
  getProfileHistory,
  getContributionSummary,
  getMemberEngagement,
};
