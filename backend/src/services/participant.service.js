// src/services/participant.service.js
//
// Preserves the batch-validate/batch-upsert pattern and the atomic
// set_contributor_target_atomic RPC usage.

const { supabaseAdmin }      = require('../config/supabase');
const { AppError, NotFoundError, BusinessRuleError, ConflictError, ForbiddenError, ValidationError } = require('../utils/errors');
const {
  participantAdditionDataSchema, participantAdditionContextSchema, participantAdditionRowSchema,
  participantAdditionCallerSchema, reviewedParticipantAdditionSchema,
  buildParticipantAdditionState, participantAdditionState,
} = require('../validators/participant-addition.validator');
const {
  participantBatchCallerSchema, participantBatchContextSchema, participantBatchRowDataSchema,
  reviewedParticipantBatchSchema, participantBatchId, participantBatchRowSchema, participantBatchRowState,
  PARTICIPANT_BATCH_MAX,
} = require('../validators/participant-batch.validator');
const {
  PARTICIPANT_UPDATE_FIELDS, participantUpdateCallerSchema, participantUpdateContextSchema, participantUpdateReadRowSchema,
  participantUpdateChangesSchema, participantUpdateRowSchema, participantUpdateResultSchema, participantUpdateAfter,
} = require('../validators/participant-update.validator');
const {
  participantRemovalCallerSchema, participantRemovalContextSchema, participantRemovalReadRowSchema, participantRemovalDeletedRowSchema,
  participantRemovalResultSchema, reviewedParticipantRemovalSchema,
} = require('../validators/participant-removal.validator');
const {
  targetSetCallerSchema, targetSetContextSchema, targetSetParametersSchema, targetSetAfter, assertTargetDueDateNotPast,
  targetSetResultFromRpc, rpcResultSchema, currentTargetSchema,
} = require('../validators/participant-target.validator');
const {
  cycleOverrideCallerSchema, cycleOverrideContextSchema, cycleOverrideParametersSchema, cycleOverrideAfter,
  cycleOverrideResultFromRpc, rpcResultSchema: cycleOverrideRpcResultSchema,
} = require('../validators/cycle-override.validator');
const audit = require('./audit.service');
const logger = require('../utils/logger');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { PAID_STATUSES } = require('../constants/ledger-status');

const PARTICIPANT_COLUMNS = 'id, container_id, workspace_member_id, role, money_enabled, tasks_enabled, added_at';
const PARTICIPANT_MEMBER_JOIN = 'workspace_members!container_participants_workspace_member_id_fkey!inner(display_name, is_proxy, role, is_active)';
const participantDirectory = (row) => ({ ...row,
  display_name: row.workspace_members?.display_name, is_proxy: row.workspace_members?.is_proxy,
  member_role: row.workspace_members?.role, is_active: row.workspace_members?.is_active,
  workspace_members: undefined, containers: undefined,
});
function assertReadResult({ data, error, count }, requireCount = false) {
  if (error || !Array.isArray(data) || (requireCount && (!Number.isSafeInteger(count) || count < 0))) {
    throw new AppError('Participants and targets are unavailable. Please try again.', 503, 'PARTICIPANTS_UNAVAILABLE');
  }
}

async function assertReadContainer({ workspaceId, containerId }) {
  const { data, error } = await supabaseAdmin.from('containers').select('id')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();
  if (error) throw new AppError('Participants are unavailable. Please try again.', 503, 'PARTICIPANTS_UNAVAILABLE');
  if (!data) throw new NotFoundError('Container not found');
}

async function getReadParticipant({ workspaceId, containerId, participantId }) {
  const { data, error } = await supabaseAdmin.from('container_participants')
    .select(`${PARTICIPANT_COLUMNS}, containers!container_participants_container_id_fkey!inner(id), ${PARTICIPANT_MEMBER_JOIN}`)
    .eq('id', participantId).eq('container_id', containerId)
    .eq('containers.workspace_id', workspaceId).is('containers.deleted_at', null)
    .eq('workspace_members.workspace_id', workspaceId).is('workspace_members.deleted_at', null)
    .maybeSingle();
  if (error) throw new AppError('Participant is unavailable. Please try again.', 503, 'PARTICIPANTS_UNAVAILABLE');
  if (!data) throw new NotFoundError('Participant not found');
  return participantDirectory(data);
}

async function listParticipantsPage({ workspaceId, containerId, pagination }) {
  await assertReadContainer({ workspaceId, containerId });
  const response = await supabaseAdmin.from('container_participants')
    .select(`${PARTICIPANT_COLUMNS}, ${PARTICIPANT_MEMBER_JOIN}`, { count: 'exact' })
    .eq('container_id', containerId)
    .eq('workspace_members.workspace_id', workspaceId).is('workspace_members.deleted_at', null)
    .order('added_at', { ascending: true }).order('id', { ascending: true })
    .range(pagination.offset, pagination.offset + pagination.perPage - 1);
  assertReadResult(response, true);
  const participants = response.data.map(participantDirectory);
  const participantById = new Map(participants.map((row) => [row.id, row]));
  const targetByParticipant = new Map();
  if (participants.length) {
    const targets = await supabaseAdmin.from('contributor_targets')
      .select('id, container_participant_id, workspace_member_id, target_amount, target_currency, due_date')
      .eq('container_id', containerId).in('container_participant_id', participants.map((row) => row.id))
      .in('workspace_member_id', participants.map((row) => row.workspace_member_id))
      .eq('is_current', true).is('cycle_id', null).limit(participants.length + 1);
    assertReadResult(targets);
    for (const target of targets.data) {
      const participant = participantById.get(target.container_participant_id);
      if (!participant || participant.workspace_member_id !== target.workspace_member_id || targetByParticipant.has(participant.id)) {
        throw new AppError('Participant targets are unavailable. Please try again.', 503, 'PARTICIPANTS_UNAVAILABLE');
      }
      targetByParticipant.set(participant.id, target);
    }
  }
  return { participants: participants.map((row) => {
    const target = targetByParticipant.get(row.id);
    return { ...row, target_id: target?.id, target_amount: target?.target_amount, target_currency: target?.target_currency, due_date: target?.due_date };
  }), count: response.count };
}

async function getTargetHistoryPage({ workspaceId, containerId, participantId, pagination }) {
  const participant = await getReadParticipant({ workspaceId, containerId, participantId });
  const response = await supabaseAdmin.from('contributor_targets')
    .select('id, cycle_id, target_amount, target_currency, due_date, is_current, superseded_by, superseded_at, set_by, set_at, set_by_member:workspace_members!set_by(display_name)', { count: 'exact' })
    .eq('container_participant_id', participantId).eq('container_id', containerId)
    .eq('workspace_member_id', participant.workspace_member_id).eq('set_by_member.workspace_id', workspaceId)
    .order('set_at', { ascending: false }).order('id', { ascending: true })
    .range(pagination.offset, pagination.offset + pagination.perPage - 1);
  assertReadResult(response, true);
  return { history: response.data.map((target) => ({ ...target, set_by_name: target.set_by_member?.display_name, set_by_member: undefined })), count: response.count };
}

async function getCycleTargetsPage({ workspaceId, containerId, participantId, pagination }) {
  const participant = await getReadParticipant({ workspaceId, containerId, participantId });
  const response = await supabaseAdmin.from('container_cycles')
    .select('id, cycle_number, cycle_start, cycle_end, status', { count: 'exact' })
    .eq('container_id', containerId).order('cycle_number', { ascending: true }).order('id', { ascending: true })
    .range(pagination.offset, pagination.offset + pagination.perPage - 1);
  assertReadResult(response, true);
  const cycleIds = response.data.map((cycle) => cycle.id);
  const targetByCycle = new Map();
  if (cycleIds.length) {
    const targets = await supabaseAdmin.from('contributor_targets')
      .select('id, cycle_id, target_amount, target_currency, due_date, set_at')
      .eq('container_participant_id', participantId).eq('container_id', containerId)
      .eq('workspace_member_id', participant.workspace_member_id).eq('is_current', true)
      .in('cycle_id', cycleIds).limit(cycleIds.length + 1);
    assertReadResult(targets);
    for (const target of targets.data) {
      if (!cycleIds.includes(target.cycle_id) || targetByCycle.has(target.cycle_id)) {
        throw new AppError('Cycle targets are unavailable. Please try again.', 503, 'PARTICIPANTS_UNAVAILABLE');
      }
      targetByCycle.set(target.cycle_id, target);
    }
  }
  return { participant, cycle_targets: response.data.map((cycle) => {
    const target = targetByCycle.get(cycle.id);
    return { cycle, target: target ? { id: target.id, amount: target.target_amount, currency: target.target_currency, due_date: target.due_date, set_at: target.set_at } : null };
  }), count: response.count };
}

async function listParticipants({ workspaceId, containerId, pagination }) {
  if (pagination) return listParticipantsPage({ workspaceId, containerId, pagination });
  const { data, error } = await supabaseAdmin
    .from('container_participants')
    .select(`
      *,
      workspace_members!container_participants_workspace_member_id_fkey (
        display_name,
        is_proxy,
        role
      ),
      contributor_targets(
        target_amount,
        target_currency,
        due_date,
        id,
        is_current,
        cycle_id
      )
    `)
    .eq('container_id', containerId);

  if (error) throw new Error(error.message);

  return (data || []).map((p) => {
    const currentTarget = (p.contributor_targets || []).find((t) => t.is_current && t.cycle_id === null);
    return {
      ...p,
      display_name:    p.workspace_members?.display_name,
      is_proxy:        p.workspace_members?.is_proxy,
      member_role:     p.workspace_members?.role,
      target_amount:   currentTarget?.target_amount,
      target_currency: currentTarget?.target_currency,
      due_date:        currentTarget?.due_date,
      target_id:       currentTarget?.id,
      workspace_members: undefined,
      contributor_targets: undefined,
    };
  });
}

const additionUnavailable = () => new AppError('Participant addition is unavailable. Please try again.', 503, 'PARTICIPANT_ADDITION_UNAVAILABLE');

async function additionOperation(operation) {
  try {
    const response = await operation();
    if (!response || response.error !== null || !Object.hasOwn(response, 'data')) throw additionUnavailable();
    return response.data;
  } catch { throw additionUnavailable(); }
}
async function readAdditionRow(operation) {
  const row = await additionOperation(operation);
  if (row !== null && (typeof row !== 'object' || Array.isArray(row))) throw additionUnavailable();
  return row;
}

/** Fresh eligibility for an explicitly selected member/container pair. */
async function getParticipantAdditionContext({ workspaceId, containerId, memberId, callerId, userId, isAdmin }) {
  if (!participantAdditionCallerSchema.safeParse({ workspaceId, containerId, memberId, callerId, userId, isAdmin }).success) {
    throw new ValidationError('Invalid participant addition context');
  }
  if (!isAdmin) throw new ForbiddenError('Only workspace admins can add participants');
  const workspace = await readAdditionRow(() => supabaseAdmin.from('workspaces')
    .select('id, name, updated_at, deleted_at').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (workspace === null) throw new NotFoundError('Workspace not found');
  if (workspace.id !== workspaceId || workspace.deleted_at !== null) throw additionUnavailable();

  const actor = await readAdditionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actor || actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Active workspace admin membership required');
  }
  const container = await readAdditionRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, enable_tasks, updated_at, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (container === null) throw new NotFoundError('Container not found');
  if (container.id !== containerId || container.workspace_id !== workspaceId || container.deleted_at !== null) throw additionUnavailable();
  if (container.container_type !== 'event' || container.status !== 'active') {
    throw new BusinessRuleError('Participant addition requires an active event container');
  }
  const member = await readAdditionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, display_name, role, is_active, is_proxy, updated_at, deleted_at')
    .eq('id', memberId).eq('workspace_id', workspaceId).eq('is_active', true)
    .eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (member === null) throw new NotFoundError('Member not found');
  if (member.id !== memberId || member.workspace_id !== workspaceId || member.deleted_at !== null) throw additionUnavailable();
  if (member.is_active !== true || member.is_proxy !== false || !['member', 'admin'].includes(member.role)) {
    throw new BusinessRuleError('The selected member must have active non-proxy workspace membership');
  }
  const existing = await readAdditionRow(() => supabaseAdmin.from('container_participants')
    .select('id, container_id, workspace_member_id').eq('container_id', containerId)
    .eq('workspace_member_id', memberId).maybeSingle());
  if (existing !== null) {
    if (existing.container_id !== containerId || existing.workspace_member_id !== memberId) throw additionUnavailable();
    throw new BusinessRuleError('The selected member already participates in this container');
  }
  const context = participantAdditionContextSchema.safeParse({
    workspace_id: workspaceId, workspace_name: workspace.name, workspace_updated_at: workspace.updated_at,
    actor_member_id: callerId, member_role: actor.role,
    container_id: containerId, container_name: container.name, container_type: container.container_type,
    container_status: container.status, enable_money: container.enable_money, enable_tasks: container.enable_tasks,
    container_updated_at: container.updated_at,
    workspace_member_id: memberId, display_name: member.display_name, selected_member_role: member.role,
    selected_member_active: member.is_active, selected_member_proxy: member.is_proxy,
    selected_member_updated_at: member.updated_at, participant: null,
  });
  if (!context.success) throw additionUnavailable();
  return context.data;
}

async function addReviewedParticipant({ workspaceId, containerId, participants, actorMemberId, actorCtx, reviewedAddition }) {
  const reviewed = reviewedParticipantAdditionSchema.safeParse(reviewedAddition);
  const requested = participantAdditionDataSchema.array().length(1).safeParse(participants);
  if (!reviewed.success || !requested.success) throw new ValidationError('One reviewed participant without targets, roles or notes is required');
  if (!reviewed.data.isAdmin) throw new ForbiddenError('Only workspace admins can add participants');
  const data = requested.data[0];
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.container_id !== containerId
      || expected.workspace_member_id !== data.workspace_member_id || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Participant addition must use the reviewed workspace, member, container and admin');
  }
  if ((data.money_enabled && !expected.enable_money) || (data.tasks_enabled && !expected.enable_tasks)) {
    throw new BusinessRuleError('Participant tracking must be enabled in the reviewed container');
  }
  let current;
  try {
    current = await getParticipantAdditionContext({ workspaceId, containerId, memberId: data.workspace_member_id,
      callerId: actorMemberId, userId: reviewed.data.userId, isAdmin: reviewed.data.isAdmin });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed participant addition is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw new ConflictError('Participant addition eligibility changed since review');
  const planned = buildParticipantAdditionState({ data, containerId,
    participantId: reviewed.data.participantId, actorMemberId });
  const { participant_id: id, ...values } = planned;
  const addedAt = new Date().toISOString();
  const inserted = await additionOperation(() => supabaseAdmin.from('container_participants')
    .upsert([{ id, ...values, added_at: addedAt }], { onConflict: 'container_id,workspace_member_id', ignoreDuplicates: true })
    .select());
  if (!Array.isArray(inserted)) throw additionUnavailable();
  // Only a confirmed empty result proves that duplicate-ignore made no change.
  if (inserted.length === 0) throw new ConflictError('The selected member was added before this approval');
  if (inserted.length !== 1) throw additionUnavailable();
  const result = participantAdditionRowSchema.safeParse(participantAdditionState(inserted[0]));
  if (!result.success || Date.parse(result.data.added_at) !== Date.parse(addedAt)
      || Object.keys(planned).some((field) => !Object.is(result.data[field], planned[field]))) throw additionUnavailable();
  try {
    await audit.log({ ...actorCtx, workspaceId, actorUserId: reviewed.data.userId, actorMemberId,
      action: AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED, targetType: 'container', targetId: containerId,
      metadata: { added_count: 1, skipped_already_present: 0, skipped_invalid_member: 0 }, required: true });
  } catch { throw additionUnavailable(); }
  return { added: inserted, skipped_already_present: 0, skipped_invalid_member: 0 };
}

/** Fresh eligibility for an explicitly selected container and bounded exact member set. */
async function getParticipantBatchContext({ workspaceId, containerId, memberIds, callerId, userId }) {
  if (!participantBatchCallerSchema.safeParse({ workspaceId, containerId, memberIds, callerId, userId }).success) {
    throw new ValidationError('Invalid participant addition context');
  }
  const workspace = await readAdditionRow(() => supabaseAdmin.from('workspaces')
    .select('id, name, updated_at, deleted_at').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (workspace === null) throw new NotFoundError('Workspace not found');
  if (workspace.id !== workspaceId || workspace.deleted_at !== null) throw additionUnavailable();

  const actor = await readAdditionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actor || actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Active workspace admin membership required');
  }
  const container = await readAdditionRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, enable_tasks, updated_at, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (container === null) throw new NotFoundError('Container not found');
  if (container.id !== containerId || container.workspace_id !== workspaceId || container.deleted_at !== null) throw additionUnavailable();
  if (!['event', 'recurring'].includes(container.container_type) || container.status !== 'active') {
    throw new BusinessRuleError('Participant addition requires an active event or recurring container');
  }
  const rows = await additionOperation(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, display_name, role, is_active, is_proxy, updated_at, deleted_at')
    .eq('workspace_id', workspaceId).in('id', memberIds).eq('is_active', true).is('deleted_at', null));
  if (!Array.isArray(rows)) throw additionUnavailable();
  const byId = new Map(rows.map((row) => [row?.id, row]));
  if (byId.size !== rows.length || rows.some((row) => !memberIds.includes(row?.id))) throw additionUnavailable();
  if (memberIds.some((id) => !byId.has(id))) throw new NotFoundError('Member not found');
  const members = memberIds.map((id) => {
    const member = byId.get(id);
    if (member.workspace_id !== workspaceId || member.deleted_at !== null || member.is_active !== true
        || !['member', 'admin'].includes(member.role) || typeof member.is_proxy !== 'boolean') throw additionUnavailable();
    return { workspace_member_id: id, display_name: member.display_name, selected_member_role: member.role,
      selected_member_proxy: member.is_proxy, selected_member_updated_at: member.updated_at };
  });
  const existing = await additionOperation(() => supabaseAdmin.from('container_participants')
    .select('id, container_id, workspace_member_id').eq('container_id', containerId).in('workspace_member_id', memberIds));
  if (!Array.isArray(existing)) throw additionUnavailable();
  if (existing.some((row) => row?.container_id !== containerId || !memberIds.includes(row?.workspace_member_id))) throw additionUnavailable();
  if (existing.length > 0) throw new BusinessRuleError('A selected member already participates in this container');
  const context = participantBatchContextSchema.safeParse({
    workspace_id: workspaceId, workspace_name: workspace.name, workspace_updated_at: workspace.updated_at,
    actor_member_id: callerId, member_role: actor.role,
    container_id: containerId, container_name: container.name, container_type: container.container_type,
    container_status: container.status, enable_money: container.enable_money, enable_tasks: container.enable_tasks,
    container_updated_at: container.updated_at, members,
  });
  if (!context.success) throw additionUnavailable();
  return context.data;
}

/**
 * Adds exactly the reviewed participants with one multi-row insert. Roles and notes are display
 * text only. Zero inserted rows prove nothing was written; a partial result (a member was added
 * elsewhere in the race window) is audited for the rows that were written and left uncertain.
 */
async function addReviewedParticipantBatch({ workspaceId, containerId, participants, actorMemberId, actorCtx, reviewedAddition }) {
  const reviewed = reviewedParticipantBatchSchema.safeParse(reviewedAddition);
  const requested = participantBatchRowDataSchema.array().min(1).max(PARTICIPANT_BATCH_MAX).safeParse(participants);
  if (!reviewed.success || !requested.success) throw new ValidationError('Reviewed participants without targets are required');
  const { expected, proposalId, userId } = reviewed.data;
  const memberIds = expected.members.map((member) => member.workspace_member_id);
  if (expected.workspace_id !== workspaceId || expected.container_id !== containerId || expected.actor_member_id !== actorMemberId
      || JSON.stringify(requested.data.map((row) => row.workspace_member_id)) !== JSON.stringify(memberIds)) {
    throw new ForbiddenError('Participant addition must use the reviewed workspace, members, container and admin');
  }
  if (requested.data.some((row) => (row.money_enabled && !expected.enable_money) || (row.tasks_enabled && !expected.enable_tasks))) {
    throw new BusinessRuleError('Participant tracking must be enabled in the reviewed container');
  }
  let current;
  try {
    current = await getParticipantBatchContext({ workspaceId, containerId, memberIds, callerId: actorMemberId, userId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed participant addition is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw new ConflictError('Participant addition eligibility changed since review');

  const planned = requested.data.map((row) => ({
    participant_id: participantBatchId(proposalId, row.workspace_member_id), container_id: containerId, ...row,
    exclude_from_public: false, added_by: actorMemberId,
  }));
  const addedAt = new Date().toISOString();
  const inserted = await additionOperation(() => supabaseAdmin.from('container_participants')
    .upsert(planned.map(({ participant_id: id, ...values }) => ({ id, ...values, added_at: addedAt })),
      { onConflict: 'container_id,workspace_member_id', ignoreDuplicates: true })
    .select());
  if (!Array.isArray(inserted)) throw additionUnavailable();
  // Only a confirmed empty result proves that duplicate-ignore made no change.
  if (inserted.length === 0) throw new ConflictError('The selected members were added before this approval');

  const auditAdded = (addedCount) => audit.log({ ...actorCtx, workspaceId, actorUserId: userId, actorMemberId,
    action: AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED, targetType: 'container', targetId: containerId,
    metadata: { added_count: addedCount, skipped_already_present: planned.length - addedCount, skipped_invalid_member: 0 }, required: true });
  if (inserted.length !== planned.length) {
    try { await auditAdded(inserted.length); } catch { /* the outcome is already uncertain */ }
    throw additionUnavailable();
  }
  const byId = new Map(inserted.map((row) => [row?.id, row]));
  const rows = planned.map((plan) => participantBatchRowSchema.safeParse(participantBatchRowState(byId.get(plan.participant_id))));
  if (byId.size !== planned.length || rows.some((row, index) => !row.success || Date.parse(row.data.added_at) !== Date.parse(addedAt)
      || Object.keys(planned[index]).some((field) => !Object.is(row.data[field], planned[index][field])))) {
    throw additionUnavailable();
  }
  try { await auditAdded(planned.length); } catch { throw additionUnavailable(); }
  return { participants: rows.map((row) => row.data) };
}

async function addParticipants({ workspaceId, containerId, participants, actorMemberId, actorCtx, reviewedAddition }) {
  if (reviewedAddition !== undefined) {
    return addReviewedParticipant({ workspaceId, containerId, participants, actorMemberId, actorCtx, reviewedAddition });
  }
  // Ordinary HTTP callers keep their existing batch and optional-target behavior.
  const { data: container, error: containerError } = await supabaseAdmin
    .from('containers')
    .select('enable_money, enable_tasks, status')
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();

  if (containerError) throw new Error(containerError.message);
  if (!container) throw new NotFoundError('Container not found');

  if (container.status !== 'active') {
    throw new BusinessRuleError('Cannot add participants to a completed or archived container');
  }

  const memberIds = participants.map(p => p.workspace_member_id);
  const { data: validMembers } = await supabaseAdmin
    .from('workspace_members')
    .select('id')
    .eq('workspace_id', workspaceId)
    .in('id', memberIds)
    .is('deleted_at', null);

  const validMemberIds = new Set((validMembers || []).map(m => m.id));

  const validParticipants = participants.filter((p) => validMemberIds.has(p.workspace_member_id));
  const skippedInvalidMember = participants.length - validParticipants.length;

  let added = [];
  let skippedAlreadyPresent = 0;

  if (validParticipants.length) {
    const upsertRows = validParticipants.map((p) => ({
      container_id:         containerId,
      workspace_member_id:  p.workspace_member_id,
      money_enabled:        container.enable_money ? (p.money_enabled ?? false) : false,
      tasks_enabled:        container.enable_tasks ? (p.tasks_enabled ?? false) : false,
      role:                 p.role  || null,
      notes:                p.notes || null,
      added_by:             actorMemberId,
    }));

    const { data: inserted, error: insertError } = await supabaseAdmin
      .from('container_participants')
      .upsert(upsertRows, { onConflict: 'container_id,workspace_member_id', ignoreDuplicates: true })
      .select();

    if (insertError) throw new Error(insertError.message);

    added = inserted || [];
    skippedAlreadyPresent = validParticipants.length - added.length;

    const insertedByMemberId = new Map(added.map((row) => [row.workspace_member_id, row]));

    for (const p of validParticipants) {
      const insertedRow = insertedByMemberId.get(p.workspace_member_id);
      if (!insertedRow || !p.target || !container.enable_money || !(p.target.amount > 0)) continue;

      const { error: targetError } = await supabaseAdmin
        .from('contributor_targets')
        .insert({
          container_participant_id: insertedRow.id,
          container_id:             containerId,
          workspace_member_id:      p.workspace_member_id,
          target_amount:            p.target.amount,
          target_currency:          p.target.currency || container.budget_currency || 'USD',
          due_date:                 p.target.due_date || null,
          set_by:                   actorMemberId,
        });

      if (targetError) {
        logger.error('Failed to create contributor target during addParticipants', {
          containerId, memberId: p.workspace_member_id, error: targetError.message,
        });
      }
    }
  }

  await audit.log({
    ...actorCtx,
    action: AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED,
    targetType: 'container',
    targetId: containerId,
    metadata: {
      added_count: added.length,
      skipped_already_present: skippedAlreadyPresent,
      skipped_invalid_member: skippedInvalidMember
    }
  });

  return {
    added,
    skipped_already_present: skippedAlreadyPresent,
    skipped_invalid_member: skippedInvalidMember
  };
}

async function addParticipantsFromGroup({ workspaceId, containerId, groupId, moneyEnabled, tasksEnabled, actorMemberId }) {
  const { data: container } = await supabaseAdmin.from('containers').select('*').eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();
  if (!container) throw new NotFoundError('Container not found');

  const { data: groupMembers } = await supabaseAdmin
    .from('group_members')
    .select('workspace_member_id, workspace_members!group_members_workspace_member_id_fkey(deleted_at)')
    .eq('group_id', groupId)
    .is('workspace_members.deleted_at', null);

  const rows = (groupMembers || []).map((gm) => ({
    container_id:        containerId,
    workspace_member_id: gm.workspace_member_id,
    money_enabled:       container.enable_money ? (moneyEnabled ?? false) : false,
    tasks_enabled:       tasksEnabled ?? false,
    added_by:            actorMemberId,
  }));

  let added = 0, skipped = 0;

  if (rows.length) {
    const { data: inserted, error } = await supabaseAdmin
      .from('container_participants')
      .upsert(rows, { onConflict: 'container_id,workspace_member_id', ignoreDuplicates: true })
      .select('id');

    if (error) throw new Error(error.message);

    added   = (inserted || []).length;
    skipped = rows.length - added;
  }

  return { added, skipped };
}

const PARTICIPANT_UPDATE_MEMBER_JOIN = 'workspace_members!container_participants_workspace_member_id_fkey!inner(display_name, is_proxy, role, is_active, workspace_id, deleted_at)';
const participantUpdateUnavailable = () => new AppError('Participant update is unavailable. Please try again.', 503, 'PARTICIPANT_UPDATE_UNAVAILABLE');
const OPEN_TASK_STATUSES = Object.freeze(['pending', 'in_progress', 'overdue']);

async function readUpdate(operation) {
  let response;
  try { response = await operation(); } catch { throw participantUpdateUnavailable(); }
  if (!response || typeof response !== 'object' || response.error || !Object.hasOwn(response, 'data')
      || (response.data !== null && (typeof response.data !== 'object' || Array.isArray(response.data)))) {
    throw participantUpdateUnavailable();
  }
  return response.data;
}
async function readUpdateCount(operation) {
  let response;
  try { response = await operation(); } catch { throw participantUpdateUnavailable(); }
  if (!response || typeof response !== 'object' || response.error || !Number.isSafeInteger(response.count) || response.count < 0) {
    throw participantUpdateUnavailable();
  }
  return response.count;
}

/**
 * Fresh eligibility and the exact current row for one explicitly selected participant. It also
 * freezes the counts that gate disabling a tracking flag, so the card shows what the change affects.
 */
async function getParticipantUpdateContext({ workspaceId, containerId, participantId, callerId, userId }) {
  if (!participantUpdateCallerSchema.safeParse({ workspaceId, containerId, participantId, callerId, userId }).success) {
    throw new ValidationError('Invalid participant update context');
  }
  const actor = await readUpdate(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actor) throw new ForbiddenError('Active workspace admin membership required');
  if (actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }
  const container = await readUpdate(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, enable_tasks, updated_at, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (container === null) throw new NotFoundError('Container not found');
  if (container.id !== containerId || container.workspace_id !== workspaceId || container.deleted_at !== null) throw participantUpdateUnavailable();
  if (!['event', 'recurring'].includes(container.container_type) || container.status !== 'active') {
    throw new BusinessRuleError('Participant updates require an active event or recurring container');
  }
  const raw = await readUpdate(() => supabaseAdmin.from('container_participants')
    .select(`id, container_id, workspace_member_id, role, notes, money_enabled, tasks_enabled, exclude_from_public, added_at, ${PARTICIPANT_UPDATE_MEMBER_JOIN}`)
    .eq('id', participantId).eq('container_id', containerId).maybeSingle());
  if (raw === null) throw new NotFoundError('Participant not found');
  const row = participantUpdateReadRowSchema.safeParse(raw);
  const member = raw.workspace_members;
  if (!row.success || row.data.id !== participantId || row.data.container_id !== containerId || !member || typeof member !== 'object'
      || Array.isArray(member) || member.workspace_id !== workspaceId || typeof member.is_proxy !== 'boolean'
      || !['member', 'admin'].includes(member.role) || typeof member.display_name !== 'string') throw participantUpdateUnavailable();
  if (member.is_active !== true || member.deleted_at !== null) {
    throw new BusinessRuleError('The participant must have an active workspace membership');
  }
  const paidEntries = await readUpdateCount(() => supabaseAdmin.from('ledger_entries').select('id', { count: 'exact', head: true })
    .eq('container_id', containerId).eq('contributor_id', row.data.workspace_member_id).in('status', PAID_STATUSES));
  const openTasks = await readUpdateCount(() => supabaseAdmin.from('container_tasks').select('id', { count: 'exact', head: true })
    .eq('container_id', containerId).eq('assigned_to', row.data.workspace_member_id).is('deleted_at', null).in('status', OPEN_TASK_STATUSES));
  const context = participantUpdateContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    container_id: containerId, container_name: container.name, container_type: container.container_type,
    container_status: container.status, enable_money: container.enable_money, enable_tasks: container.enable_tasks,
    container_updated_at: container.updated_at,
    participant: { participant_id: row.data.id, workspace_member_id: row.data.workspace_member_id, display_name: member.display_name,
      selected_member_role: member.role, selected_member_proxy: member.is_proxy, money_enabled: row.data.money_enabled,
      tasks_enabled: row.data.tasks_enabled, role: row.data.role, notes: row.data.notes,
      exclude_from_public: row.data.exclude_from_public, added_at: row.data.added_at },
    open_task_count: openTasks, paid_entry_count: paidEntries,
  });
  if (!context.success) throw participantUpdateUnavailable();
  return context.data;
}

/**
 * Applies exactly the reviewed tracking/label changes to exactly the reviewed participant row. The
 * table has no version column, so the write is compare-and-set on every reviewed column value; zero
 * matched rows prove nothing was written. Any error, unverifiable result or failed audit after the
 * write is uncertain and is never retried.
 */
async function updateReviewedParticipant({ workspaceId, containerId, participantId, expected, changes, actorCtx, proposalId }) {
  const reviewed = participantUpdateContextSchema.safeParse(expected);
  const requested = participantUpdateChangesSchema.safeParse(changes);
  const invalid = () => new ValidationError('Valid reviewed participant update details are required');
  if (!reviewed.success || !requested.success || reviewed.data.workspace_id !== workspaceId || reviewed.data.container_id !== containerId
      || reviewed.data.participant.participant_id !== participantId || actorCtx?.actorMemberId !== reviewed.data.actor_member_id
      || actorCtx?.workspaceId !== workspaceId || !actorCtx?.actorUserId || typeof proposalId !== 'string') throw invalid();
  let state;
  try {
    state = participantUpdateAfter(reviewed.data, { container_id: containerId, participant_id: participantId, ...requested.data });
  } catch (err) {
    if (err.code === 'BUSINESS_RULE_VIOLATION') throw err;
    throw invalid();
  }
  const planned = participantUpdateChangesSchema.parse(Object.fromEntries(PARTICIPANT_UPDATE_FIELDS
    .filter((field) => requested.data[field] !== undefined).map((field) => [field, requested.data[field]])));
  if (JSON.stringify(planned) !== JSON.stringify(requested.data)) throw invalid();

  let current;
  try {
    current = await getParticipantUpdateContext({ workspaceId, containerId, participantId,
      callerId: reviewed.data.actor_member_id, userId: actorCtx.actorUserId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed participant is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(reviewed.data)) throw new ConflictError('The participant changed since review');

  const before = reviewed.data.participant;
  const changedFields = PARTICIPANT_UPDATE_FIELDS.filter((field) => planned[field] !== undefined);
  let response;
  try {
    let query = supabaseAdmin.from('container_participants').update(planned)
      .eq('id', participantId).eq('container_id', containerId).eq('workspace_member_id', before.workspace_member_id)
      .eq('money_enabled', before.money_enabled).eq('tasks_enabled', before.tasks_enabled)
      .eq('exclude_from_public', before.exclude_from_public);
    query = before.role === null ? query.is('role', null) : query.eq('role', before.role);
    query = before.notes === null ? query.is('notes', null) : query.eq('notes', before.notes);
    response = await query
      .select('id, container_id, workspace_member_id, money_enabled, tasks_enabled, role, notes, exclude_from_public').maybeSingle();
  } catch { throw participantUpdateUnavailable(); }
  if (response && response.error === null && response.data === null) {
    throw new ConflictError('The participant changed and can no longer be updated');
  }
  const row = participantUpdateRowSchema.safeParse(response && response.error === null ? response.data : undefined);
  const result = row.success ? participantUpdateResultSchema.safeParse({
    participant_id: row.data.id, container_id: row.data.container_id, workspace_member_id: row.data.workspace_member_id,
    money_enabled: row.data.money_enabled, tasks_enabled: row.data.tasks_enabled, role: row.data.role, notes: row.data.notes,
    exclude_from_public: row.data.exclude_from_public }) : null;
  if (!result || !result.success || JSON.stringify(result.data) !== JSON.stringify(state)) throw participantUpdateUnavailable();

  try {
    await audit.log({ ...actorCtx, workspaceId, action: AUDIT_ACTIONS.CONTAINER_PARTICIPANT_UPDATED, targetType: 'container',
      targetId: containerId, required: true,
      metadata: { participant_id: participantId, workspace_member_id: before.workspace_member_id, fields: changedFields,
        agent_initiated: true, proposal_id: proposalId } });
  } catch { throw participantUpdateUnavailable(); }
  return result.data;
}

const targetSetUnavailable = () => new AppError('Setting the target is unavailable. Please try again.', 503, 'PARTICIPANT_TARGET_UNAVAILABLE');
const TARGET_READ_COLUMNS = 'id, container_participant_id, target_amount, target_currency, due_date, set_at';
async function readTarget(operation) {
  let response;
  try { response = await operation(); } catch { throw targetSetUnavailable(); }
  if (!response || typeof response !== 'object' || response.error || !Object.hasOwn(response, 'data')
      || (response.data !== null && (typeof response.data !== 'object' || Array.isArray(response.data)))) throw targetSetUnavailable();
  return response.data;
}
async function readTargetCount(operation) {
  let response;
  try { response = await operation(); } catch { throw targetSetUnavailable(); }
  if (!response || typeof response !== 'object' || response.error || !Number.isSafeInteger(response.count) || response.count < 0) {
    throw targetSetUnavailable();
  }
  return response.count;
}

/**
 * Fresh eligibility and the exact stored base target for one explicitly selected participant: an active
 * admin, an active event or recurring container with money tracking, a money-enabled participant whose
 * workspace member is active, and the workspace base currency (the only currency a target may be set in).
 * It also counts the per-cycle targets that already exist, which this action never changes.
 */
async function getTargetSetContext({ workspaceId, containerId, participantId, callerId, userId }) {
  if (!targetSetCallerSchema.safeParse({ workspaceId, containerId, participantId, callerId, userId }).success) {
    throw new ValidationError('Invalid target selection');
  }
  const actor = await readTarget(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actor) throw new ForbiddenError('Active workspace admin membership required');
  if (actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }
  const workspace = await readTarget(() => supabaseAdmin.from('workspaces').select('id, base_currency, deleted_at')
    .eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (workspace === null) throw new NotFoundError('Workspace not found');
  if (workspace.id !== workspaceId || workspace.deleted_at !== null || typeof workspace.base_currency !== 'string') throw targetSetUnavailable();
  const container = await readTarget(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, updated_at, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (container === null) throw new NotFoundError('Container not found');
  if (container.id !== containerId || container.workspace_id !== workspaceId || container.deleted_at !== null) throw targetSetUnavailable();
  if (!['event', 'recurring'].includes(container.container_type) || container.status !== 'active') {
    throw new BusinessRuleError('Targets can only be set in an active event or recurring container');
  }
  if (container.enable_money !== true) throw new BusinessRuleError('Container does not have money tracking enabled');
  const raw = await readTarget(() => supabaseAdmin.from('container_participants')
    .select(`id, container_id, workspace_member_id, role, notes, money_enabled, tasks_enabled, exclude_from_public, added_at, ${PARTICIPANT_UPDATE_MEMBER_JOIN}`)
    .eq('id', participantId).eq('container_id', containerId).maybeSingle());
  if (raw === null) throw new NotFoundError('Participant not found');
  const row = participantUpdateReadRowSchema.safeParse(raw);
  const member = raw.workspace_members;
  if (!row.success || row.data.id !== participantId || row.data.container_id !== containerId || !member || typeof member !== 'object'
      || Array.isArray(member) || member.workspace_id !== workspaceId || typeof member.is_proxy !== 'boolean'
      || !['member', 'admin'].includes(member.role) || typeof member.display_name !== 'string') throw targetSetUnavailable();
  if (member.is_active !== true || member.deleted_at !== null) throw new BusinessRuleError('The participant must have an active workspace membership');
  if (row.data.money_enabled !== true) throw new BusinessRuleError('Money tracking must be enabled for the selected participant');
  const stored = await readTarget(() => supabaseAdmin.from('contributor_targets').select(TARGET_READ_COLUMNS)
    .eq('container_participant_id', participantId).is('cycle_id', null).eq('is_current', true).maybeSingle());
  let currentTarget = null;
  if (stored !== null) {
    const parsed = currentTargetSchema.safeParse({ target_id: stored.id, target_amount: stored.target_amount,
      target_currency: stored.target_currency, due_date: stored.due_date, set_at: stored.set_at });
    if (!parsed.success || stored.container_participant_id !== participantId) throw targetSetUnavailable();
    currentTarget = parsed.data;
  }
  const generated = await readTargetCount(() => supabaseAdmin.from('contributor_targets').select('id', { count: 'exact', head: true })
    .eq('container_participant_id', participantId).not('cycle_id', 'is', null).eq('is_current', true));
  const context = targetSetContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin', workspace_base_currency: workspace.base_currency,
    container_id: containerId, container_name: container.name, container_type: container.container_type,
    container_status: container.status, enable_money: container.enable_money, container_updated_at: container.updated_at,
    participant: { participant_id: row.data.id, workspace_member_id: row.data.workspace_member_id, display_name: member.display_name,
      selected_member_role: member.role, selected_member_proxy: member.is_proxy, money_enabled: row.data.money_enabled },
    current_target: currentTarget, generated_cycle_target_count: generated,
  });
  if (!context.success) throw targetSetUnavailable();
  return context.data;
}

/**
 * Applies exactly the reviewed base target through the existing atomic RPC. The RPC takes no version
 * token, so the reviewed context is re-read and compared immediately before the call, and the RPC's own
 * answer is certified afterwards: the new row must be the reviewed target and the row it superseded must
 * be the reviewed previous target. A mismatch means another writer won the race inside the RPC; the write
 * has already happened, so it is audited as unverified and left indeterminate, never retried.
 */
async function setReviewedTarget({ workspaceId, containerId, participantId, expected, parameters, actorCtx, proposalId }) {
  const reviewed = targetSetContextSchema.safeParse(expected);
  const requested = targetSetParametersSchema.safeParse(parameters);
  const invalid = () => new ValidationError('Valid reviewed target details are required');
  if (!reviewed.success || !requested.success || reviewed.data.workspace_id !== workspaceId || reviewed.data.container_id !== containerId
      || reviewed.data.participant.participant_id !== participantId || requested.data.container_id !== containerId
      || requested.data.participant_id !== participantId || actorCtx?.actorMemberId !== reviewed.data.actor_member_id
      || actorCtx?.workspaceId !== workspaceId || !actorCtx?.actorUserId || typeof proposalId !== 'string') throw invalid();
  let state;
  try {
    state = targetSetAfter(reviewed.data, requested.data);
  } catch (err) {
    if (err.code === 'BUSINESS_RULE_VIOLATION') throw err;
    throw invalid();
  }
  try { assertTargetDueDateNotPast(requested.data.due_date); } catch { throw new ConflictError('The target due date has passed since review'); }

  let current;
  try {
    current = await getTargetSetContext({ workspaceId, containerId, participantId,
      callerId: reviewed.data.actor_member_id, userId: actorCtx.actorUserId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed participant is no longer available for a target');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(reviewed.data)) throw new ConflictError('The participant or its target changed since review');

  let response;
  try {
    response = await supabaseAdmin.rpc('set_contributor_target_atomic', {
      p_container_participant_id: participantId, p_container_id: containerId,
      p_workspace_member_id: reviewed.data.participant.workspace_member_id,
      p_target_amount: requested.data.target_amount, p_target_currency: requested.data.target_currency,
      p_due_date: requested.data.due_date, p_set_by: reviewed.data.actor_member_id,
    });
  } catch { throw targetSetUnavailable(); }
  if (!response || typeof response !== 'object') throw targetSetUnavailable();
  if (response.error) {
    // The RPC is one transaction, so a reported unique violation wrote nothing.
    if (response.error.code === '23505') throw new ConflictError('A target was just set for this participant. Refresh and try again.');
    throw targetSetUnavailable();
  }
  const rpc = rpcResultSchema.safeParse(response.data);
  const auditBase = { ...actorCtx, workspaceId, action: AUDIT_ACTIONS.CONTAINER_TARGET_SET, targetType: 'container', targetId: containerId, required: true };
  const metadata = { participant_id: participantId, workspace_member_id: reviewed.data.participant.workspace_member_id,
    target_amount: requested.data.target_amount, target_currency: requested.data.target_currency, due_date: requested.data.due_date,
    scope: state.scope, agent_initiated: true, proposal_id: proposalId };
  let result;
  try {
    result = targetSetResultFromRpc(reviewed.data, requested.data, response.data);
  } catch {
    // The write happened but cannot be certified as the reviewed change: record it, never claim success.
    try {
      await audit.log({ ...auditBase, metadata: { ...metadata, outcome: 'unverified',
        ...(rpc.success ? { target_id: rpc.data.new_target.id, previous_target_id: rpc.data.previous_target?.id ?? null } : {}) } });
    } catch { /* the indeterminate receipt below already tells the caller the outcome is unknown */ }
    throw targetSetUnavailable();
  }
  try {
    await audit.log({ ...auditBase, metadata: { ...metadata, target_id: rpc.data.new_target.id,
      previous_target_id: result.previous_target?.target_id ?? null } });
  } catch { throw targetSetUnavailable(); }
  return result;
}

const cycleOverrideUnavailable = () => new AppError('Applying the cycle override is unavailable. Please try again.', 503, 'CYCLE_OVERRIDE_UNAVAILABLE');
async function readOverrideRow(operation) {
  let response;
  try { response = await operation(); } catch { throw cycleOverrideUnavailable(); }
  if (!response || typeof response !== 'object' || response.error || !Object.hasOwn(response, 'data')
      || (response.data !== null && (typeof response.data !== 'object' || Array.isArray(response.data)))) throw cycleOverrideUnavailable();
  return response.data;
}
async function readOverrideCount(operation) {
  let response;
  try { response = await operation(); } catch { throw cycleOverrideUnavailable(); }
  if (!response || typeof response !== 'object' || response.error || !Number.isSafeInteger(response.count) || response.count < 0) {
    throw cycleOverrideUnavailable();
  }
  return response.count;
}
const CYCLE_OVERRIDE_REASONS = Object.freeze({
  actor_not_admin: 'Workspace admin membership changed since review',
  container_not_eligible: 'The reviewed container is no longer an active recurring pool',
  cycle_not_found: 'The reviewed cycle no longer exists',
  cycle_changed: 'The cycle changed since review',
  cycle_has_paid_entries: 'The cycle now has confirmed or resolved payments and cannot be paused',
  participant_not_eligible: 'The reviewed participant is no longer eligible',
  no_cycle_target: 'The participant no longer has a target in this cycle',
  target_changed: 'The participant\'s cycle target changed since review',
  member_has_paid_entries: 'The member has now paid in this cycle and cannot be skipped',
});

/**
 * Fresh eligibility for one explicitly selected cycle (and optionally one participant of its pool): an active
 * admin, an active recurring pool, an upcoming/open cycle of that pool and the workspace base currency. For a
 * member override it also reads the participant's exact current cycle target and the paid-entry counts that
 * decide whether pausing or skipping is still allowed. A member without a current cycle target has nothing to
 * skip or adjust, and this action never creates one.
 */
async function getCycleOverrideContext({ workspaceId, containerId, cycleId, participantId = null, callerId, userId }) {
  if (!cycleOverrideCallerSchema.safeParse({ workspaceId, containerId, cycleId, participantId, callerId, userId }).success) {
    throw new ValidationError('Invalid cycle selection');
  }
  const actor = await readOverrideRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actor) throw new ForbiddenError('Active workspace admin membership required');
  if (actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }
  const workspace = await readOverrideRow(() => supabaseAdmin.from('workspaces').select('id, base_currency, deleted_at')
    .eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (workspace === null) throw new NotFoundError('Workspace not found');
  if (workspace.id !== workspaceId || workspace.deleted_at !== null || typeof workspace.base_currency !== 'string') throw cycleOverrideUnavailable();
  const container = await readOverrideRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, updated_at, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (container === null) throw new NotFoundError('Container not found');
  if (container.id !== containerId || container.workspace_id !== workspaceId || container.deleted_at !== null) throw cycleOverrideUnavailable();
  if (container.container_type !== 'recurring' || container.status !== 'active') {
    throw new BusinessRuleError('Cycle overrides can only be applied in an active recurring pool');
  }
  const cycle = await readOverrideRow(() => supabaseAdmin.from('container_cycles')
    .select('id, container_id, cycle_number, cycle_start, cycle_end, status')
    .eq('id', cycleId).eq('container_id', containerId).maybeSingle());
  if (cycle === null) throw new NotFoundError('Cycle not found');
  if (cycle.id !== cycleId || cycle.container_id !== containerId) throw cycleOverrideUnavailable();
  if (!['upcoming', 'open'].includes(cycle.status)) throw new BusinessRuleError('Can only override upcoming or open cycles');
  const cyclePaid = await readOverrideCount(() => supabaseAdmin.from('ledger_entries').select('id', { count: 'exact', head: true })
    .eq('cycle_id', cycleId).in('status', PAID_STATUSES));

  let participant = null;
  if (participantId !== null) {
    const raw = await readOverrideRow(() => supabaseAdmin.from('container_participants')
      .select(`id, container_id, workspace_member_id, role, notes, money_enabled, tasks_enabled, exclude_from_public, added_at, ${PARTICIPANT_UPDATE_MEMBER_JOIN}`)
      .eq('id', participantId).eq('container_id', containerId).maybeSingle());
    if (raw === null) throw new NotFoundError('Participant not found');
    const row = participantUpdateReadRowSchema.safeParse(raw);
    const member = raw.workspace_members;
    if (!row.success || row.data.id !== participantId || row.data.container_id !== containerId || !member || typeof member !== 'object'
        || Array.isArray(member) || member.workspace_id !== workspaceId || typeof member.is_proxy !== 'boolean'
        || !['member', 'admin'].includes(member.role) || typeof member.display_name !== 'string') throw cycleOverrideUnavailable();
    if (member.is_active !== true || member.deleted_at !== null) throw new BusinessRuleError('The participant must have an active workspace membership');
    if (row.data.money_enabled !== true) throw new BusinessRuleError('Money tracking must be enabled for the selected participant');
    const stored = await readOverrideRow(() => supabaseAdmin.from('contributor_targets').select(TARGET_READ_COLUMNS)
      .eq('container_participant_id', participantId).eq('cycle_id', cycleId).eq('is_current', true).maybeSingle());
    if (stored === null) throw new BusinessRuleError('The participant has no target in this cycle to skip or adjust');
    const parsed = currentTargetSchema.safeParse({ target_id: stored.id, target_amount: stored.target_amount,
      target_currency: stored.target_currency, due_date: stored.due_date, set_at: stored.set_at });
    if (!parsed.success || stored.container_participant_id !== participantId) throw cycleOverrideUnavailable();
    const memberPaid = await readOverrideCount(() => supabaseAdmin.from('ledger_entries').select('id', { count: 'exact', head: true })
      .eq('cycle_id', cycleId).eq('contributor_id', row.data.workspace_member_id).in('status', PAID_STATUSES));
    participant = { participant_id: row.data.id, workspace_member_id: row.data.workspace_member_id, display_name: member.display_name,
      selected_member_role: member.role, selected_member_proxy: member.is_proxy, money_enabled: row.data.money_enabled,
      paid_entry_count: memberPaid, current_target: parsed.data };
  }
  const context = cycleOverrideContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin', workspace_base_currency: workspace.base_currency,
    container_id: containerId, container_name: container.name, container_type: container.container_type,
    container_status: container.status, container_updated_at: container.updated_at,
    cycle: { cycle_id: cycle.id, cycle_number: cycle.cycle_number, cycle_start: cycle.cycle_start, cycle_end: cycle.cycle_end,
      status: cycle.status, paid_entry_count: cyclePaid },
    participant,
  });
  if (!context.success) throw cycleOverrideUnavailable();
  return context.data;
}

/**
 * Applies exactly the reviewed override through apply_cycle_override_atomic: the cycle status flip or the
 * target supersede/replace and the override row happen in one transaction that re-checks the reviewed cycle
 * status and the reviewed target id under row locks. The reviewed context is also re-read and compared first,
 * and the RPC's answer is certified afterwards; a successful write that cannot be certified is audited as
 * unverified and left indeterminate, never retried. An `applied: false` answer wrote nothing.
 */
async function applyReviewedCycleOverride({ workspaceId, containerId, cycleId, participantId = null, expected, parameters, actorCtx, proposalId }) {
  const reviewed = cycleOverrideContextSchema.safeParse(expected);
  const requested = cycleOverrideParametersSchema.safeParse(parameters);
  const invalid = () => new ValidationError('Valid reviewed cycle override details are required');
  if (!reviewed.success || !requested.success || reviewed.data.workspace_id !== workspaceId || reviewed.data.container_id !== containerId
      || reviewed.data.cycle.cycle_id !== cycleId || (reviewed.data.participant?.participant_id ?? null) !== participantId
      || requested.data.container_id !== containerId || requested.data.cycle_id !== cycleId
      || requested.data.participant_id !== participantId || actorCtx?.actorMemberId !== reviewed.data.actor_member_id
      || actorCtx?.workspaceId !== workspaceId || !actorCtx?.actorUserId || typeof proposalId !== 'string') throw invalid();
  let state;
  try {
    state = cycleOverrideAfter(reviewed.data, requested.data);
  } catch (err) {
    if (err.code === 'BUSINESS_RULE_VIOLATION') throw err;
    throw invalid();
  }

  let current;
  try {
    current = await getCycleOverrideContext({ workspaceId, containerId, cycleId, participantId,
      callerId: reviewed.data.actor_member_id, userId: actorCtx.actorUserId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed cycle or participant is no longer available for this override');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(reviewed.data)) throw new ConflictError('The cycle or its targets changed since review');

  const memberOverride = requested.data.override_type !== 'pause_pool';
  let response;
  try {
    response = await supabaseAdmin.rpc('apply_cycle_override_atomic', {
      p_workspace_id: workspaceId, p_container_id: containerId, p_cycle_id: cycleId, p_override_type: requested.data.override_type,
      p_member_id: memberOverride ? reviewed.data.participant.workspace_member_id : null,
      p_new_target: requested.data.new_target, p_new_currency: requested.data.new_currency, p_reason: requested.data.reason,
      p_set_by: reviewed.data.actor_member_id, p_expected_cycle_status: reviewed.data.cycle.status,
      p_expected_target_id: memberOverride ? reviewed.data.participant.current_target.target_id : null,
    });
  } catch { throw cycleOverrideUnavailable(); }
  if (!response || typeof response !== 'object' || response.error) throw cycleOverrideUnavailable();
  const data = response.data;
  if (data && typeof data === 'object' && !Array.isArray(data) && data.applied === false) {
    // The RPC reports a refusal only before it writes anything.
    if (Object.hasOwn(CYCLE_OVERRIDE_REASONS, data.reason)) throw new ConflictError(CYCLE_OVERRIDE_REASONS[data.reason]);
    throw cycleOverrideUnavailable();
  }
  const rpc = cycleOverrideRpcResultSchema.safeParse(data);
  const auditBase = { ...actorCtx, workspaceId, action: AUDIT_ACTIONS.CYCLE_OVERRIDE_APPLIED, targetType: 'container_cycle', targetId: cycleId, required: true };
  const metadata = { container_id: containerId, override_type: requested.data.override_type,
    participant_id: participantId, workspace_member_id: reviewed.data.participant?.workspace_member_id ?? null,
    new_target: requested.data.new_target, new_currency: requested.data.new_currency, effect: state.effect,
    agent_initiated: true, proposal_id: proposalId };
  let result;
  try {
    result = cycleOverrideResultFromRpc(reviewed.data, requested.data, data);
  } catch {
    // The write happened but cannot be certified as the reviewed change: record it, never claim success.
    try {
      await audit.log({ ...auditBase, metadata: { ...metadata, outcome: 'unverified',
        ...(rpc.success ? { override_id: rpc.data.override.id, previous_target_id: rpc.data.previous_target?.id ?? null,
          new_target_id: rpc.data.new_target?.id ?? null } : {}) } });
    } catch { /* the indeterminate receipt below already tells the caller the outcome is unknown */ }
    throw cycleOverrideUnavailable();
  }
  try {
    await audit.log({ ...auditBase, metadata: { ...metadata, override_id: rpc.data.override.id,
      previous_target_id: result.previous_target?.target_id ?? null, new_target_id: rpc.data.new_target?.id ?? null } });
  } catch { throw cycleOverrideUnavailable(); }
  return result;
}

async function updateParticipant({ containerId, participantId, data }) {
  const allowed  = ['money_enabled','tasks_enabled','role','notes','exclude_from_public'];
  const updates  = {};
  for (const field of allowed) { if (data[field] !== undefined) updates[field] = data[field]; }

  if (!Object.keys(updates).length) {
    const { data: p } = await supabaseAdmin.from('container_participants').select('*').eq('id', participantId).single();
    return p;
  }

  // Mirrors the container-level guard on disabling money tracking with
  // existing ledger entries.
  if (updates.money_enabled === false) {
    const { data: participantRow } = await supabaseAdmin
      .from('container_participants').select('workspace_member_id').eq('id', participantId).eq('container_id', containerId).maybeSingle();

    if (participantRow) {
      const { count, error: countErr } = await supabaseAdmin
        .from('ledger_entries')
        .select('*', { count: 'exact', head: true })
        .eq('container_id', containerId)
        .eq('contributor_id', participantRow.workspace_member_id)
        .in('status', PAID_STATUSES);

      if (countErr) throw new Error(countErr.message);
      if (count > 0) throw new BusinessRuleError('Cannot disable money tracking for a participant with confirmed (or resolved) ledger entries');
    }
  }

  const { data: participant, error } = await supabaseAdmin
    .from('container_participants').update(updates).eq('id', participantId).eq('container_id', containerId).select().maybeSingle();

  if (error) throw new Error(error.message);
  if (!participant) throw new NotFoundError('Participant not found');

  return participant;
}

async function removeParticipant({ containerId, participantId }) {
  const { data: participant } = await supabaseAdmin.from('container_participants').select('*').eq('id', participantId).eq('container_id', containerId).maybeSingle();
  if (!participant) throw new NotFoundError('Participant not found');

  const { count, error: countErr } = await supabaseAdmin
    .from('ledger_entries').select('*', { count: 'exact', head: true }).eq('container_id', containerId).eq('contributor_id', participant.workspace_member_id).in('status', PAID_STATUSES);
  if (countErr) throw new Error(countErr.message);
  if (count > 0) throw new BusinessRuleError('Cannot remove participant with confirmed (or resolved) ledger entries');

  await supabaseAdmin.from('container_participants').delete().eq('id', participantId);
}

async function setTarget({ containerId, participantId, amount, currency, due_date, actorMemberId }) {
  const { data: participant } = await supabaseAdmin
    .from('container_participants')
    .select('*, containers!container_participants_container_id_fkey(enable_money)')
    .eq('id', participantId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (!participant) throw new NotFoundError('Participant not found');
  if (!participant.containers?.enable_money) throw new BusinessRuleError('Container does not have money tracking enabled');

  // Single atomic RPC instead of three sequential, non-transactional
  // writes.
  const { data: rpcResult, error } = await supabaseAdmin.rpc('set_contributor_target_atomic', {
    p_container_participant_id: participantId,
    p_container_id:             containerId,
    p_workspace_member_id:      participant.workspace_member_id,
    p_target_amount:             amount,
    p_target_currency:           currency,
    p_due_date:                  due_date || null,
    p_set_by:                    actorMemberId,
  });

  if (error) {
    // Two concurrent first-time target writes: the partial unique index rejects the loser.
    if (error.code === '23505') throw new ConflictError('A target was just set for this participant. Refresh and try again.');
    throw new Error(error.message);
  }

  return { target: rpcResult.new_target, previous_target: rpcResult.previous_target };
}

async function getTargetHistory({ workspaceId, containerId, participantId, pagination }) {
  if (pagination) return getTargetHistoryPage({ workspaceId, containerId, participantId, pagination });
  const { data, error } = await supabaseAdmin
    .from('contributor_targets')
    .select('*, set_by_member:workspace_members!set_by(display_name)')
    .eq('container_participant_id', participantId)
    .order('set_at', { ascending: false });

  if (error) throw new Error(error.message);

  return (data || []).map((t) => ({ ...t, set_by_name: t.set_by_member?.display_name, set_by_member: undefined }));
}

async function getCycleTargets({ workspaceId, containerId, participantId, pagination }) {
  // Paginated agent reads expose stored scheduling/target data only. The
  // legacy payment classification compares base amounts to original-currency
  // targets and sums an unbounded ledger query; it is unsuitable for narration.
  if (pagination) return getCycleTargetsPage({ workspaceId, containerId, participantId, pagination });
  const { data: participant } = await supabaseAdmin
    .from('container_participants')
    .select('*, workspace_members!container_participants_workspace_member_id_fkey(display_name)')
    .eq('id', participantId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (!participant) throw new NotFoundError('Participant not found');

  const { data: cycles } = await supabaseAdmin.from('container_cycles').select('*').eq('container_id', containerId).order('cycle_number', { ascending: true });

  const { data: cycleTargets } = await supabaseAdmin
    .from('contributor_targets').select('*').eq('container_participant_id', participantId).eq('is_current', true).not('cycle_id', 'is', null);

  const { data: ledger } = await supabaseAdmin
    .from('ledger_entries').select('cycle_id, base_amount, status').eq('contributor_id', participant.workspace_member_id).eq('container_id', containerId).in('status', PAID_STATUSES);

  const result = (cycles || []).map((c) => {
    const target    = (cycleTargets || []).find((ct) => ct.cycle_id === c.id);
    const confirmed = (ledger || []).filter((le) => le.cycle_id === c.id).reduce((s, le) => s + parseFloat(le.base_amount || 0), 0);
    const tAmount   = parseFloat(target?.target_amount || 0);
    let status = 'pending';
    if (!target) status = 'skipped';
    else if (confirmed >= tAmount) status = 'paid';
    else if (confirmed > 0) status = 'partial';
    else if (c.status === 'closed') status = 'overdue';
    return {
      cycle:             { id: c.id, cycle_number: c.cycle_number, cycle_start: c.cycle_start, cycle_end: c.cycle_end, status: c.status },
      target:            target ? { id: target.id, amount: target.target_amount, currency: target.target_currency } : null,
      confirmed_paid_base: confirmed,
      status,
    };
  });

  return { participant: { ...participant, display_name: participant.workspace_members?.display_name, workspace_members: undefined }, cycle_targets: result };
}

async function overrideCycle({ workspaceId, containerId, cycleId, data, actorMemberId, actorCtx }) {
  const { data: cycle } = await supabaseAdmin.from('container_cycles').select('*').eq('id', cycleId).eq('container_id', containerId).maybeSingle();
  if (!cycle) throw new NotFoundError('Cycle not found');
  if (!['upcoming','open'].includes(cycle.status)) throw new BusinessRuleError('Can only override upcoming or open cycles');

  if (data.override_type === 'skip_member'   && !data.member_id)  throw new BusinessRuleError('member_id required for skip_member override');
  if (data.override_type === 'adjust_target' && !data.new_target) throw new BusinessRuleError('new_target required for adjust_target override');

  const { data: override, error } = await supabaseAdmin
    .from('pool_cycle_overrides')
    .insert({ container_id: containerId, cycle_start: cycle.cycle_start, override_type: data.override_type, member_id: data.member_id || null, new_target: data.new_target || null, new_currency: data.new_currency || null, reason: data.reason || null, created_by: actorMemberId })
    .select()
    .single();

  if (error) throw new Error(error.message);

  if (data.override_type === 'pause_pool') {
    await supabaseAdmin.from('container_cycles').update({ status: 'skipped' }).eq('id', cycleId);
  }

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CYCLE_OVERRIDE_APPLIED, targetType: 'container_cycle', targetId: cycleId, metadata: { override_type: data.override_type } });

  return override;
}

const participantRemovalUnavailable = () => new AppError('Participant removal is unavailable. Please try again.', 503, 'PARTICIPANT_REMOVAL_UNAVAILABLE');
const REMOVAL_UNSETTLED_ENTRY_STATUSES = Object.freeze(['pending', 'proof_uploaded', 'disputed']);

/**
 * Fresh admin authority and the exact current participant row for one explicitly selected participant, with the
 * server-counted effects of removing it. The paid-entry restriction is read last and refuses the removal, exactly
 * like the ordinary route. The member's own workspace state is shown but never blocks (parity with the route).
 */
async function getParticipantRemovalContext({ workspaceId, containerId, participantId, callerId, userId }) {
  if (!participantRemovalCallerSchema.safeParse({ workspaceId, containerId, participantId, callerId, userId }).success) {
    throw new ValidationError('Invalid participant removal context');
  }
  const read = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw participantRemovalUnavailable(); }
    if (!response || typeof response !== 'object' || response.error || !Object.hasOwn(response, 'data')
        || (response.data !== null && (typeof response.data !== 'object' || Array.isArray(response.data)))) {
      throw participantRemovalUnavailable();
    }
    return response.data;
  };
  const countOf = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw participantRemovalUnavailable(); }
    if (!response || typeof response !== 'object' || response.error || !Number.isSafeInteger(response.count) || response.count < 0) {
      throw participantRemovalUnavailable();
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
  const container = await read(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, enable_tasks, updated_at, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (container === null) throw new NotFoundError('Container not found');
  if (container.id !== containerId || container.workspace_id !== workspaceId || container.deleted_at !== null) throw participantRemovalUnavailable();
  const raw = await read(() => supabaseAdmin.from('container_participants')
    .select(`id, container_id, workspace_member_id, role, money_enabled, tasks_enabled, exclude_from_public, added_at, ${PARTICIPANT_UPDATE_MEMBER_JOIN}`)
    .eq('id', participantId).eq('container_id', containerId).maybeSingle());
  if (raw === null) throw new NotFoundError('Participant not found');
  const row = participantRemovalReadRowSchema.safeParse(raw);
  const member = raw.workspace_members;
  if (!row.success || row.data.id !== participantId || row.data.container_id !== containerId || !member || typeof member !== 'object'
      || Array.isArray(member) || member.workspace_id !== workspaceId || typeof member.is_proxy !== 'boolean'
      || typeof member.is_active !== 'boolean' || !['member', 'admin'].includes(member.role) || typeof member.display_name !== 'string'
      || (member.deleted_at !== null && typeof member.deleted_at !== 'string')) throw participantRemovalUnavailable();
  const memberId = row.data.workspace_member_id;
  const unsettled = await countOf(() => supabaseAdmin.from('ledger_entries').select('id', { count: 'exact', head: true })
    .eq('container_id', containerId).eq('contributor_id', memberId).in('status', REMOVAL_UNSETTLED_ENTRY_STATUSES));
  const openTasks = await countOf(() => supabaseAdmin.from('container_tasks').select('id', { count: 'exact', head: true })
    .eq('container_id', containerId).eq('assigned_to', memberId).is('deleted_at', null).in('status', OPEN_TASK_STATUSES));
  const targets = await countOf(() => supabaseAdmin.from('contributor_targets').select('id', { count: 'exact', head: true })
    .eq('container_participant_id', participantId));
  const carryForwards = await countOf(() => supabaseAdmin.from('cycle_carry_forwards').select('id', { count: 'exact', head: true })
    .eq('container_participant_id', participantId));
  const paid = await countOf(() => supabaseAdmin.from('ledger_entries').select('id', { count: 'exact', head: true })
    .eq('container_id', containerId).eq('contributor_id', memberId).in('status', PAID_STATUSES));
  if (paid > 0) throw new BusinessRuleError('Cannot remove participant with confirmed (or resolved) ledger entries');
  const context = participantRemovalContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    container: { container_id: container.id, name: container.name, container_type: container.container_type, status: container.status,
      enable_money: container.enable_money, enable_tasks: container.enable_tasks, updated_at: container.updated_at },
    participant: { participant_id: row.data.id, workspace_member_id: memberId, display_name: member.display_name,
      selected_member_role: member.role, selected_member_proxy: member.is_proxy,
      member_active: member.is_active === true && member.deleted_at === null,
      role: row.data.role, money_enabled: row.data.money_enabled, tasks_enabled: row.data.tasks_enabled,
      exclude_from_public: row.data.exclude_from_public, added_at: row.data.added_at },
    effects: { paid_entry_count: paid, unsettled_entry_count: unsettled, open_task_count: openTasks,
      target_count: targets, carry_forward_count: carryForwards },
  });
  if (!context.success) throw participantRemovalUnavailable();
  return context.data;
}

/**
 * Deletes exactly the reviewed participant row with one conditional delete (compare-and-set on every reviewed column;
 * the table has no version column). The paid-entry restriction and every count are re-read just before the write, so
 * any change makes the proposal stale. Zero matched rows prove nothing was written; any error, unverifiable result or
 * failed required audit is uncertain and is never retried. Ledger entries, tasks and audit history are never touched;
 * target history and carry-forward records are removed by the database cascade and were shown on the card.
 */
async function removeReviewedParticipant({ workspaceId, containerId, participantId, expected, actorCtx, proposalId }) {
  const reviewed = reviewedParticipantRemovalSchema.safeParse({
    userId: actorCtx?.actorUserId, proposalId, expected,
    parameters: { container_id: containerId, participant_id: participantId },
  });
  if (!reviewed.success || reviewed.data.expected.workspace_id !== workspaceId || actorCtx?.workspaceId !== workspaceId
      || reviewed.data.expected.container.container_id !== containerId
      || reviewed.data.expected.participant.participant_id !== participantId
      || reviewed.data.expected.actor_member_id !== actorCtx?.actorMemberId) {
    throw new ValidationError('Valid reviewed participant removal details are required');
  }
  const { expected: context, userId } = reviewed.data;
  let current;
  try {
    current = await getParticipantRemovalContext({ workspaceId, containerId, participantId, callerId: context.actor_member_id, userId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed participant removal is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(context)) throw new ConflictError('The participant or its effects changed since review');

  const before = context.participant;
  let response;
  try {
    let query = supabaseAdmin.from('container_participants').delete()
      .eq('id', participantId).eq('container_id', containerId).eq('workspace_member_id', before.workspace_member_id)
      .eq('money_enabled', before.money_enabled).eq('tasks_enabled', before.tasks_enabled)
      .eq('exclude_from_public', before.exclude_from_public).eq('added_at', before.added_at);
    query = before.role === null ? query.is('role', null) : query.eq('role', before.role);
    response = await query.select('id, container_id, workspace_member_id').maybeSingle();
  } catch { throw participantRemovalUnavailable(); }
  if (response && response.error === null && response.data === null) {
    throw new ConflictError('The participant changed and can no longer be removed');
  }
  const deleted = participantRemovalDeletedRowSchema.safeParse(response && response.error === null ? response.data : undefined);
  const certified = deleted.success ? participantRemovalResultSchema.safeParse({
    container_id: deleted.data.container_id, participant_id: deleted.data.id, workspace_member_id: deleted.data.workspace_member_id }) : null;
  if (!certified || !certified.success || certified.data.container_id !== containerId || certified.data.participant_id !== participantId
      || certified.data.workspace_member_id !== before.workspace_member_id) throw participantRemovalUnavailable();
  try {
    await audit.log({ ...actorCtx, workspaceId, action: AUDIT_ACTIONS.CONTAINER_PARTICIPANT_REMOVED, targetType: 'container',
      targetId: containerId, required: true,
      metadata: { agent_initiated: true, proposal_id: proposalId, participant_id: participantId,
        workspace_member_id: before.workspace_member_id, unsettled_entry_count: context.effects.unsettled_entry_count,
        open_task_count: context.effects.open_task_count, deleted_target_count: context.effects.target_count,
        deleted_carry_forward_count: context.effects.carry_forward_count } });
  } catch { throw participantRemovalUnavailable(); }
  return certified.data;
}

module.exports = { listParticipants, getParticipantAdditionContext, getParticipantBatchContext, addReviewedParticipantBatch, addParticipants, addParticipantsFromGroup, getParticipantUpdateContext, updateReviewedParticipant, getParticipantRemovalContext, removeReviewedParticipant, getTargetSetContext, setReviewedTarget, getCycleOverrideContext, applyReviewedCycleOverride, updateParticipant, removeParticipant, setTarget, getTargetHistory, getCycleTargets, overrideCycle };
