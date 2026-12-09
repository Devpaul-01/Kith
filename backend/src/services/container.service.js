// src/services/container.service.js
//
// Container CRUD/lifecycle/summary/cycles/public-view logic. Preserves
// the fail-closed count-query guards, the atomic convert-to-recurring
// RPC, and all notification/audit orchestration.

const { supabaseAdmin }      = require('../config/supabase');
const { AppError, NotFoundError, BusinessRuleError, ForbiddenError, ValidationError, ConflictError } = require('../utils/errors');
const { z } = require('zod');
const {
  containerCreationDataSchema, containerCreationContextSchema, createWorkspaceSchema,
  containerCreationStateSchema, buildContainerCreationState, containerCreationStateKeys,
  recurringStartIsInPast,
} = require('../validators/workspace.validator');
const {
  containerArchiveCallerSchema, containerArchiveContextSchema, containerArchiveReadRowSchema,
  containerArchiveResultSchema, containerArchiveRowSchema,
} = require('../validators/container-archive.validator');
const {
  CONTAINER_UPDATE_CHANGE_FIELDS, containerUpdateCallerSchema, containerUpdateContextSchema,
  containerUpdateReadRowSchema, containerUpdateWorkspaceRowSchema, containerUpdateChangesSchema,
  containerUpdateResultSchema, containerUpdateRowSchema, containerUpdateChanges, recurrenceEndIsInPast,
} = require('../validators/container-update.validator');
const {
  containerCompletionCallerSchema, containerCompletionContextSchema, containerCompletionReadRowSchema,
  reviewedContainerCompletionSchema, containerCompletionAfter, containerCompletionResultSchema,
} = require('../validators/container-completion.validator');
const {
  containerDeletionCallerSchema, containerDeletionContextSchema, containerDeletionReadRowSchema,
  reviewedContainerDeletionSchema, containerDeletionAfter, containerDeletionResultSchema,
} = require('../validators/container-deletion.validator');
const { disputeRaiseMemberRowSchema } = require('../validators/dispute-raise.validator');
const { generatePublicToken } = require('../utils/crypto');
const { generateUploadUrl }   = require('./storage.service');
const notification = require('./notification.service');
const audit        = require('./audit.service');
const { getQueue } = require('../queues');
const logger       = require('../utils/logger');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { getSort } = require('../utils/sorting');
const { PAID_STATUSES } = require('../constants/ledger-status');

// Metadata reads do not need public-link tokens, files, participant records,
// or embedded ledger rows. The legacy HTTP views keep their existing shape.
const CONTAINER_LIST_COLUMNS = 'id, name, subtitle, container_type, status, enable_money, enable_tasks, event_date, recurrence_cadence, recurrence_start, recurrence_end, created_at, updated_at, completed_at';
const CONTAINER_METADATA_COLUMNS = `${CONTAINER_LIST_COLUMNS}, description, event_type, event_type_category, budget_target, budget_currency, recurrence_days, carry_forward_unpaid, auto_generate_cycles, outcome_details, converted_from_id`;

async function listContainers({ workspaceId, typeFilter, statusFilter, sortQuery = {}, includeDeleted, pagination }) {
  let query = supabaseAdmin
    .from('containers')
    .select(
      pagination ? CONTAINER_LIST_COLUMNS : '*, container_participants(id), ledger_entries(base_amount, status)',
      pagination ? { count: 'exact' } : undefined
    )
    .eq('workspace_id', workspaceId);

  // includeDeleted is only ever true for an admin's explicit "show deleted"
  // request (see container.controller.js) — everyone else always gets the
  // normal, non-deleted view, same as before this parameter existed.
  query = includeDeleted ? query.not('deleted_at', 'is', null) : query.is('deleted_at', null);

  if (typeFilter)   query = query.eq('container_type', typeFilter);
  if (statusFilter) query = query.eq('status', statusFilter);

  const { field: safeSort, ascending } = getSort(sortQuery, { allowed: ['created_at', 'name', 'event_date'], defaultField: 'created_at' });
  query = query.order(safeSort, { ascending });

  if (pagination) {
    query = query.order('id', { ascending: true })
      .range(pagination.offset, pagination.offset + pagination.perPage - 1);
  }
  const { data, error, count } = await query;
  if (error || !Array.isArray(data)
      || (pagination && (!Number.isSafeInteger(count) || count < 0))) {
    throw new AppError('Containers are unavailable. Please try again.', 503, 'CONTAINERS_UNAVAILABLE');
  }
  if (pagination) return { containers: data, count };

  const containers = data.map((c) => {
    const participants       = c.container_participants || [];
    const ledger             = c.ledger_entries        || [];
    const totalConfirmedBase = ledger
      .filter((le) => PAID_STATUSES.includes(le.status))
      .reduce((s, le) => s + parseFloat(le.base_amount || 0), 0);
    return {
      ...c,
      container_participants: undefined,
      ledger_entries:         undefined,
      participant_count:      participants.length,
      total_confirmed_base:   totalConfirmedBase,
    };
  });

  const activeCount = containers.filter((c) => c.status === 'active').length;
  return { containers, meta: { total: containers.length, active_count: activeCount } };
}

const containerCreationCallerSchema = z.object({
  workspaceId: z.string().uuid(), callerId: z.string().uuid(),
  userId: z.string().uuid(), isAdmin: z.boolean(),
}).strict();
const reviewedContainerCreationSchema = z.object({
  userId: z.string().uuid(), isAdmin: z.boolean(),
  expected: containerCreationContextSchema, containerId: z.string().uuid(),
}).strict();
const containerCreationWorkspaceSchema = z.object({
  id: z.string().uuid(), name: containerCreationContextSchema.shape.workspace_name,
  base_currency: createWorkspaceSchema.shape.base_currency,
  updated_at: z.string().datetime({ offset: true }),
  deleted_at: z.string().datetime({ offset: true }).nullable(),
});
const containerCreationMemberSchema = z.object({
  id: z.string().uuid(), workspace_id: z.string().uuid(), user_id: z.string().uuid(),
  role: z.enum(['member', 'admin']), is_active: z.boolean(), is_proxy: z.boolean(),
  deleted_at: z.string().datetime({ offset: true }).nullable(),
});
const containerCreationTimestampsSchema = z.object({
  created_at: z.string().max(35).datetime({ offset: true }),
  updated_at: z.string().max(35).datetime({ offset: true }),
});
const containerCreationUnavailable = () => new AppError(
  'Container creation is unavailable. Please try again.', 503, 'CONTAINER_CREATION_UNAVAILABLE',
);

async function containerCreationOperation(operation) {
  let response;
  try { response = await operation(); } catch { throw containerCreationUnavailable(); }
  if (!response || typeof response !== 'object' || Array.isArray(response)
      || !Object.hasOwn(response, 'data') || !Object.hasOwn(response, 'error')) {
    throw containerCreationUnavailable();
  }
  return response;
}

async function readContainerCreationRow(operation) {
  const response = await containerCreationOperation(operation);
  if (response.error !== null || (response.data !== null
      && (typeof response.data !== 'object' || Array.isArray(response.data)))) {
    throw containerCreationUnavailable();
  }
  return response.data;
}

/** Read the actual workspace/admin eligibility; agent handlers never query. */
async function getContainerCreationContext({ workspaceId, callerId, userId, isAdmin }) {
  if (!containerCreationCallerSchema.safeParse({ workspaceId, callerId, userId, isAdmin }).success) {
    throw new ValidationError('Invalid container creation context');
  }
  if (!isAdmin) throw new ForbiddenError('Only workspace admins can create containers');

  const workspaceRaw = await readContainerCreationRow(() => supabaseAdmin.from('workspaces')
    .select('id, name, base_currency, updated_at, deleted_at').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!workspaceRaw) throw new NotFoundError('Workspace not found');
  const workspace = containerCreationWorkspaceSchema.safeParse(workspaceRaw);
  if (!workspace.success || workspace.data.id !== workspaceId) throw containerCreationUnavailable();
  if (workspace.data.deleted_at !== null) throw new NotFoundError('Workspace not found');

  const memberRaw = await readContainerCreationRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!memberRaw) throw new ForbiddenError('Active admin membership required');
  const member = containerCreationMemberSchema.safeParse(memberRaw);
  if (!member.success) throw containerCreationUnavailable();
  if (member.data.id !== callerId || member.data.workspace_id !== workspaceId || member.data.user_id !== userId
      || member.data.role !== 'admin' || !member.data.is_active || member.data.is_proxy || member.data.deleted_at !== null) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }

  return containerCreationContextSchema.parse({
    workspace_id: workspaceId, workspace_name: workspace.data.name, workspace_updated_at: workspace.data.updated_at,
    actor_member_id: callerId, member_role: member.data.role, workspace_base_currency: workspace.data.base_currency,
  });
}

async function createReviewedContainer({ workspaceId, data, actorMemberId, actorCtx, reviewedCreation }) {
  const reviewed = reviewedContainerCreationSchema.safeParse(reviewedCreation);
  const approved = containerCreationDataSchema.safeParse(data);
  if (!reviewed.success || !approved.success || !containerCreationCallerSchema.safeParse({
    workspaceId, callerId: actorMemberId, userId: reviewed.data?.userId, isAdmin: reviewed.data?.isAdmin,
  }).success) throw new ValidationError('Invalid reviewed container creation');
  if (!reviewed.data.isAdmin) throw new ForbiddenError('Only workspace admins can create containers');
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Container creation must use the reviewed workspace and admin');
  }

  let current;
  try {
    current = await getContainerCreationContext({ workspaceId, callerId: actorMemberId,
      userId: reviewed.data.userId, isAdmin: reviewed.data.isAdmin });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN'].includes(err.code)) {
      throw new ConflictError('The reviewed container creation is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new ConflictError('The workspace or creation eligibility changed since review');
  }

  // Pools never backfill cycles: a start that passed since review is stale.
  if (approved.data.container_type === 'recurring' && recurringStartIsInPast(approved.data.recurrence_start)) {
    throw new ConflictError('The reviewed recurring start date has passed');
  }

  const state = buildContainerCreationState({ data: approved.data, workspaceId,
    containerId: reviewed.data.containerId, actorMemberId, workspaceBaseCurrency: current.workspace_base_currency });
  const { container_id: containerId, ...values } = state;
  const createdAt = new Date().toISOString();
  // Reuse the existing PK for the server-owned ID. A duplicate or uncertain
  // insert never triggers a replay/repair path or repeats side effects.
  const response = await containerCreationOperation(() => supabaseAdmin.from('containers')
    .insert({ id: containerId, ...values, created_at: createdAt, updated_at: createdAt })
    .select().single());
  if (response.error !== null || !response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
    throw containerCreationUnavailable();
  }
  const raw = response.data;
  const actual = containerCreationStateSchema.safeParse(Object.fromEntries(
    containerCreationStateKeys(state.container_type).map((field) => [field, field === 'container_id' ? raw.id : raw[field]]),
  ));
  const timestamps = containerCreationTimestampsSchema.safeParse(raw);
  if (!actual.success || JSON.stringify(actual.data) !== JSON.stringify(state) || !timestamps.success
      || Date.parse(timestamps.data.created_at) !== Date.parse(createdAt)
      || Date.parse(timestamps.data.updated_at) !== Date.parse(createdAt)) {
    throw containerCreationUnavailable();
  }

  // The receipt certifies the pool row only. Cycles are generated
  // asynchronously; a failed enqueue is logged and recovered by the daily
  // cycle-gen-maintenance fan-out, never by replaying the insert.
  if (state.container_type === 'recurring') {
    try {
      await getQueue('cycle-generation-queue').add(
        'generate-cycles',
        { container_id: containerId, generate_months_ahead: 3 },
        { attempts: 3 },
      );
    } catch (queueErr) {
      logger.error('Failed to enqueue initial cycle generation for an agent-created pool — will be picked up by daily maintenance job', {
        containerId,
        error: queueErr.message,
      });
    }
  }

  try {
    await audit.log({
      ...actorCtx, workspaceId, actorUserId: reviewed.data.userId, actorMemberId, required: true,
      action: AUDIT_ACTIONS.CONTAINER_CREATED, targetType: 'container', targetId: containerId,
      metadata: { name: state.name, container_type: state.container_type },
    });
  } catch { throw containerCreationUnavailable(); }
  return raw;
}

async function createContainer({ workspaceId, data, actorMemberId, actorCtx, reviewedCreation }) {
  if (reviewedCreation !== undefined) {
    return createReviewedContainer({ workspaceId, data, actorMemberId, actorCtx, reviewedCreation });
  }
  // Existing HTTP callers keep their route-gated validation and defaults.
  const { data: container, error } = await supabaseAdmin
    .from('containers')
    .insert({
      workspace_id:         workspaceId,
      name:                 data.name,
      subtitle:             data.subtitle             || null,
      description:          data.description          || null,
      container_type:       data.container_type,
      enable_money:         data.enable_money         ?? false,
      enable_tasks:         data.enable_tasks         ?? false,
      event_date:           data.event_date           || null,
      event_type:           data.event_type           || null,
      event_type_category:  data.event_type_category  || 'other',
      recurrence_cadence:   data.recurrence_cadence   || null,
      recurrence_days:      data.recurrence_days      || null,
      recurrence_start:     data.recurrence_start     || null,
      recurrence_end:       data.recurrence_end       || null,
      carry_forward_unpaid: data.carry_forward_unpaid ?? false,
      budget_target:        data.budget_target        || null,
      budget_currency:      data.budget_currency      || null,
      created_by:           actorMemberId,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);

  if (container.container_type === 'recurring') {
    try {
      await getQueue('cycle-generation-queue').add(
        'generate-cycles',
        { container_id: container.id, generate_months_ahead: 3 },
        { attempts: 3 }
      );
    } catch (queueErr) {
      logger.error('Failed to enqueue initial cycle generation — will be picked up by daily maintenance job', {
        containerId: container.id,
        error: queueErr.message,
      });
    }
  }

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_CREATED, targetType: 'container', targetId: container.id, metadata: { name: container.name, container_type: container.container_type } });

  return container;
}

async function getContainer({ workspaceId, containerId, callerMemberId, metadataOnly = false }) {
  const { data: container, error } = await supabaseAdmin
    .from('containers')
    .select(metadataOnly ? CONTAINER_METADATA_COLUMNS : `
      id, workspace_id, name, subtitle, description,
      container_type, status, enable_money, enable_tasks,
      event_date, event_type, event_type_category,
      budget_target, budget_currency,
      recurrence_cadence, recurrence_days, recurrence_start, recurrence_end,
      carry_forward_unpaid, auto_generate_cycles,
      public_token, public_show_names,
      outcome_details, outcome_files, converted_from_id,
      created_by, created_at, updated_at, completed_at, deleted_at,
      container_participants(id)
    `)
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw new AppError('Containers are unavailable. Please try again.', 503, 'CONTAINERS_UNAVAILABLE');
  if (!container) throw new NotFoundError('Container not found');
  if (metadataOnly) return { container };

  const participantCount = (container.container_participants || []).length;

  let currentCycle = null;
  if (container.container_type === 'recurring') {
    const { data: cycle } = await supabaseAdmin
      .from('container_cycles')
      .select('*')
      .eq('container_id', containerId)
      .in('status', ['open', 'upcoming'])
      .order('cycle_start', { ascending: true })
      .limit(1)
      .maybeSingle();
    currentCycle = cycle || null;
  }

  const { data: participation } = await supabaseAdmin
    .from('container_participants')
    .select('*')
    .eq('container_id', containerId)
    .eq('workspace_member_id', callerMemberId)
    .maybeSingle();

  const { container_participants, ...cleanContainer } = container;

  return {
    container:                  cleanContainer,
    current_cycle:              currentCycle,
    tasks_enabled:              container.enable_tasks,
    money_enabled:              container.enable_money,
    participant_count:          participantCount,
    current_user_participation: participation || null,
  };
}

const CONTAINER_UPDATE_ALLOWED_FIELDS = [
  'name', 'subtitle', 'description', 'event_date', 'event_type',
  'event_type_category', 'budget_target', 'budget_currency',
  'public_show_names', 'carry_forward_unpaid', 'recurrence_end',
  'enable_tasks', 'enable_money', 'cover_photos',
];

async function updateContainer({ workspaceId, containerId, data, actorCtx }) {
  const { data: current, error: fetchErr } = await supabaseAdmin
    .from('containers').select('*').eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!current) throw new NotFoundError('Container not found');

  if (data.enable_money === false && current.enable_money === true) {
    // Fails loud (500) on a count-query error instead of silently
    // proceeding to disable money tracking.
    const { count, error: countErr } = await supabaseAdmin
      .from('ledger_entries').select('*', { count: 'exact', head: true }).eq('container_id', containerId);
    if (countErr) throw new Error(countErr.message);
    if (count > 0) throw new BusinessRuleError('Cannot disable money tracking — ledger entries exist');
  }

  const updates = {};
  for (const field of CONTAINER_UPDATE_ALLOWED_FIELDS) {
    if (data[field] !== undefined) updates[field] = data[field];
  }

  if (!Object.keys(updates).length) return current;

  updates.updated_at = new Date().toISOString();

  const { data: container, error } = await supabaseAdmin
    .from('containers').update(updates).eq('id', containerId).select().single();

  if (error) throw new Error(error.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_SETTINGS_CHANGED, targetType: 'container', targetId: containerId, metadata: { fields: Object.keys(updates).filter((k) => k !== 'updated_at') } });

  return container;
}

async function completeContainer({ workspaceId, containerId, data, actorMemberId, actorCtx }) {
  const { data: container, error: fetchErr } = await supabaseAdmin
    .from('containers').select('*').eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!container) throw new NotFoundError('Container not found');
  if (container.status !== 'active') throw new BusinessRuleError('Only active containers can be completed');

  const now = new Date().toISOString();

  const { data: updated, error: updateErr } = await supabaseAdmin
    .from('containers')
    .update({ status: 'completed', completed_at: now, outcome_details: data.outcome_details || null, outcome_files: data.outcome_files, updated_at: now })
    .eq('id', containerId)
    .select()
    .single();

  if (updateErr) throw new Error(updateErr.message);

  const { error: milestoneErr } = await supabaseAdmin
    .from('milestones')
    .insert({
      workspace_id:   workspaceId,
      title:          `${container.name} completed`,
      milestone_date: now.split('T')[0],
      description:    data.outcome_details || null,
      milestone_type: 'custom',
      created_by:     actorMemberId,
    });

  if (milestoneErr) {
    logger.error('Failed to auto-create milestone on container completion', { containerId, error: milestoneErr.message });
  }

  const { data: participants } = await supabaseAdmin
    .from('container_participants').select('workspace_member_id').eq('container_id', containerId);

  await notification.send({ type: 'container_completed', workspaceId, recipientIds: (participants || []).map((p) => p.workspace_member_id), referenceType: 'container', referenceId: containerId, variables: { container: container.name } });
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_COMPLETED, targetType: 'container', targetId: containerId });

  return updated;
}

// convert_event_to_recurring_atomic runs the container insert and
// participant upsert inside one Postgres transaction, so a failure
// partway through can't leave an orphan recurring container with no
// participants.
async function convertToRecurring({ workspaceId, containerId, data, actorMemberId, actorCtx }) {
  const { data: source, error: fetchErr } = await supabaseAdmin
    .from('containers').select('*').eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!source) throw new NotFoundError('Container not found');
  if (source.container_type !== 'event') throw new BusinessRuleError('Only event containers can be converted to recurring');
  if (!['active', 'completed'].includes(source.status)) throw new BusinessRuleError('Container must be active or completed to convert');

  const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc('convert_event_to_recurring_atomic', {
    p_source_container_id: containerId,
    p_workspace_id:        workspaceId,
    p_new_name:            data.new_name             || source.name,
    p_recurrence_cadence:  data.recurrence_cadence,
    p_recurrence_days:     data.recurrence_days      || null,
    p_recurrence_start:    data.recurrence_start,
    p_recurrence_end:      data.recurrence_end       || null,
    p_carry_forward_unpaid: data.carry_forward_unpaid,
    p_created_by:          actorMemberId,
  });

  if (rpcErr) throw new Error(rpcErr.message);

  const newContainer = rpcResult;

  try {
    await getQueue('cycle-generation-queue').add(
      'generate-cycles',
      { container_id: newContainer.id, generate_months_ahead: 3 },
      { attempts: 3 }
    );
  } catch (queueErr) {
    logger.error('Failed to enqueue cycle generation after conversion — will be picked up by daily maintenance job', {
      containerId: newContainer.id,
      error: queueErr.message,
    });
  }

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_CONVERTED_TO_RECURRING, targetType: 'container', targetId: newContainer.id, metadata: { source_container_id: containerId } });

  return { new_container: newContainer, source_container_id: containerId };
}

async function archiveContainer({ workspaceId, containerId, actorCtx }) {
  const { data, error } = await supabaseAdmin
    .from('containers')
    .update({ status: 'archived', updated_at: new Date().toISOString() })
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .in('status', ['active', 'completed'])
    .is('deleted_at', null)
    .select()
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Container not found or cannot be archived');

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_ARCHIVED, targetType: 'container', targetId: containerId });

  return data;
}

const containerArchiveUnavailable = () => new AppError('Container archive information is unavailable. Please try again.', 503, 'CONTAINER_ARCHIVE_UNAVAILABLE');

/** Fresh admin authority and eligibility for archiving one explicitly selected container. */
async function getContainerArchiveContext({ workspaceId, containerId, callerId, userId }) {
  if (!containerArchiveCallerSchema.safeParse({ workspaceId, containerId, callerId, userId }).success) {
    throw new ValidationError('Invalid container archive context');
  }
  const read = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw containerArchiveUnavailable(); }
    // A response without a data key is malformed, not an empty result.
    if (!response || response.error || !Object.prototype.hasOwnProperty.call(response, 'data')) throw containerArchiveUnavailable();
    return response.data ?? null;
  };
  const actor = await read(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, display_name, updated_at, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (actor && !disputeRaiseMemberRowSchema.safeParse(actor).success) throw containerArchiveUnavailable();
  if (!actor || actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Only an active workspace admin can archive containers');
  }
  const row = await read(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, enable_tasks, updated_at, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!row) throw new NotFoundError('Container not found');
  const parsed = containerArchiveReadRowSchema.safeParse(row);
  if (!parsed.success || parsed.data.id !== containerId || parsed.data.workspace_id !== workspaceId) throw containerArchiveUnavailable();
  if (!['active', 'completed'].includes(parsed.data.status)) {
    throw new BusinessRuleError('Only active or completed containers can be archived');
  }
  const selected = containerArchiveContextSchema.safeParse({ workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    container: { container_id: parsed.data.id, name: parsed.data.name, container_type: parsed.data.container_type,
      status: parsed.data.status, enable_money: parsed.data.enable_money, enable_tasks: parsed.data.enable_tasks,
      updated_at: parsed.data.updated_at } });
  if (!selected.success) throw containerArchiveUnavailable();
  return selected.data;
}

/**
 * Archives exactly the reviewed container version with one conditional update that
 * matches the approved status and updated_at. Zero matched rows prove nothing was
 * written (stale); any error or unverifiable result is uncertain and not retried.
 */
async function archiveReviewedContainer({ workspaceId, containerId, expected, actorCtx, proposalId }) {
  const reviewed = containerArchiveContextSchema.safeParse(expected);
  if (!reviewed.success || reviewed.data.workspace_id !== workspaceId || reviewed.data.container.container_id !== containerId) {
    throw new ValidationError('Valid reviewed container archive details are required');
  }
  let response;
  try {
    response = await supabaseAdmin.from('containers')
      .update({ status: 'archived', updated_at: new Date().toISOString() })
      .eq('id', containerId).eq('workspace_id', workspaceId)
      .eq('status', reviewed.data.container.status).eq('updated_at', reviewed.data.container.updated_at)
      .is('deleted_at', null).select('id, status, updated_at').maybeSingle();
  } catch { throw containerArchiveUnavailable(); }
  if (response && response.error === null && response.data === null) {
    throw new ConflictError('The container changed and can no longer be archived');
  }
  const row = containerArchiveRowSchema.safeParse(response?.error === null ? response.data : undefined);
  if (!row.success || row.data.id !== containerId) throw containerArchiveUnavailable();
  try {
    await audit.log({ ...actorCtx, workspaceId, action: AUDIT_ACTIONS.CONTAINER_ARCHIVED, targetType: 'container',
      targetId: containerId, required: true, metadata: { agent_initiated: true, proposal_id: proposalId } });
  } catch { throw containerArchiveUnavailable(); }
  const result = containerArchiveResultSchema.safeParse({ container_id: row.data.id, status: row.data.status, updated_at: row.data.updated_at });
  if (!result.success) throw containerArchiveUnavailable();
  return result.data;
}

const containerCompletionUnavailable = () => new AppError('Container completion information is unavailable. Please try again.', 503, 'CONTAINER_COMPLETION_UNAVAILABLE');
const COMPLETION_OPEN_TASK_STATUSES = Object.freeze(['pending', 'in_progress', 'overdue']);
const COMPLETION_UNSETTLED_ENTRY_STATUSES = Object.freeze(['pending', 'proof_uploaded', 'disputed']);

/** Fresh admin authority, eligibility and server-counted effects for completing one explicitly selected container. */
async function getContainerCompletionContext({ workspaceId, containerId, callerId, userId }) {
  if (!containerCompletionCallerSchema.safeParse({ workspaceId, containerId, callerId, userId }).success) {
    throw new ValidationError('Invalid container completion context');
  }
  const read = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw containerCompletionUnavailable(); }
    if (!response || response.error || !Object.prototype.hasOwnProperty.call(response, 'data')) throw containerCompletionUnavailable();
    return response.data ?? null;
  };
  const countOf = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw containerCompletionUnavailable(); }
    if (!response || response.error || !Number.isInteger(response.count) || response.count < 0) throw containerCompletionUnavailable();
    return response.count;
  };
  const actor = await read(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, display_name, updated_at, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (actor && !disputeRaiseMemberRowSchema.safeParse(actor).success) throw containerCompletionUnavailable();
  if (!actor || actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Only an active workspace admin can complete containers');
  }
  const row = await read(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, enable_tasks, updated_at, completed_at, outcome_details, outcome_files, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!row) throw new NotFoundError('Container not found');
  const parsed = containerCompletionReadRowSchema.safeParse(row);
  if (!parsed.success || parsed.data.id !== containerId || parsed.data.workspace_id !== workspaceId) throw containerCompletionUnavailable();
  if (parsed.data.status !== 'active') throw new BusinessRuleError('Only active containers can be completed');
  if (parsed.data.completed_at !== null || parsed.data.outcome_details !== null || parsed.data.outcome_files.length > 0) {
    throw new BusinessRuleError('The container already has completion data and cannot be completed by the agent');
  }
  const participantCount = await countOf(() => supabaseAdmin.from('container_participants')
    .select('id', { count: 'exact', head: true }).eq('container_id', containerId));
  const openTaskCount = await countOf(() => supabaseAdmin.from('container_tasks')
    .select('id', { count: 'exact', head: true }).eq('container_id', containerId).is('deleted_at', null)
    .in('status', COMPLETION_OPEN_TASK_STATUSES));
  const unsettledCount = await countOf(() => supabaseAdmin.from('ledger_entries')
    .select('id', { count: 'exact', head: true }).eq('container_id', containerId).in('status', COMPLETION_UNSETTLED_ENTRY_STATUSES));
  const selected = containerCompletionContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    container: { container_id: parsed.data.id, name: parsed.data.name, container_type: parsed.data.container_type, status: parsed.data.status,
      enable_money: parsed.data.enable_money, enable_tasks: parsed.data.enable_tasks, updated_at: parsed.data.updated_at },
    effects: { participant_count: participantCount, open_task_count: openTaskCount, unsettled_entry_count: unsettledCount },
  });
  if (!selected.success) throw containerCompletionUnavailable();
  return selected.data;
}

/**
 * Completes exactly the reviewed container version with one conditional update, then performs the
 * ordinary orchestration as best-effort follow-ups: a "<name> completed" milestone (fixed ID, so a
 * receipt can locate it) and participant notifications. Zero matched rows prove nothing was written
 * (stale); any error, unverifiable result or failed required audit is uncertain and never retried.
 * Outcome files are never written. updated_at is set by a database trigger and is not compared
 * with the application clock; completed_at is ours and must match it exactly.
 */
async function completeReviewedContainer({ workspaceId, containerId, expected, parameters, actorCtx, proposalId }) {
  const reviewed = reviewedContainerCompletionSchema.safeParse({ userId: actorCtx?.actorUserId, proposalId, expected, parameters });
  if (!reviewed.success || reviewed.data.expected.workspace_id !== workspaceId || actorCtx?.workspaceId !== workspaceId
      || reviewed.data.expected.container.container_id !== containerId || reviewed.data.parameters.container_id !== containerId
      || reviewed.data.expected.actor_member_id !== actorCtx?.actorMemberId) {
    throw new ValidationError('Valid reviewed container completion details are required');
  }
  const { expected: context, parameters: requested, userId } = reviewed.data;
  let plan;
  try { plan = containerCompletionAfter(context, requested, proposalId); } catch { throw new ValidationError('Valid reviewed container completion details are required'); }
  let current;
  try {
    current = await getContainerCompletionContext({ workspaceId, containerId, callerId: context.actor_member_id, userId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed container completion is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(context)) throw new ConflictError('The container changed since review');

  const now = new Date().toISOString();
  let response;
  try {
    response = await supabaseAdmin.from('containers')
      .update({ status: 'completed', completed_at: now, outcome_details: requested.outcome_details, updated_at: now })
      .eq('id', containerId).eq('workspace_id', workspaceId)
      .eq('status', 'active').eq('updated_at', context.container.updated_at)
      .is('deleted_at', null).is('completed_at', null).is('outcome_details', null)
      .select('id, status, completed_at, outcome_details, updated_at').maybeSingle();
  } catch { throw containerCompletionUnavailable(); }
  if (response && response.error === null && response.data === null) {
    throw new ConflictError('The container changed and can no longer be completed');
  }
  const row = response?.error === null ? response.data : undefined;
  const milestoneId = plan.effects.milestone.milestone_id;
  const certified = containerCompletionResultSchema.safeParse(row && typeof row === 'object' ? {
    container_id: row.id, status: row.status, completed_at: row.completed_at, updated_at: row.updated_at,
    outcome_details: row.outcome_details, milestone: { milestone_id: milestoneId, outcome: 'unconfirmed' } } : undefined);
  if (!certified.success || certified.data.container_id !== containerId
      || Date.parse(certified.data.completed_at) !== Date.parse(now)
      || !(Date.parse(certified.data.updated_at) > Date.parse(context.container.updated_at))
      || certified.data.outcome_details !== requested.outcome_details) {
    throw containerCompletionUnavailable();
  }
  try {
    await audit.log({ ...actorCtx, workspaceId, action: AUDIT_ACTIONS.CONTAINER_COMPLETED, targetType: 'container', targetId: containerId,
      required: true, metadata: { agent_initiated: true, proposal_id: proposalId, previous_status: 'active', milestone_id: milestoneId,
        participant_count: context.effects.participant_count, open_task_count: context.effects.open_task_count,
        unsettled_entry_count: context.effects.unsettled_entry_count } });
  } catch { throw containerCompletionUnavailable(); }

  // Best-effort follow-ups of the certified completion; neither can fail or undo it.
  let milestoneOutcome = 'unconfirmed';
  try {
    const milestone = await supabaseAdmin.from('milestones').insert({
      id: milestoneId, workspace_id: workspaceId, title: plan.effects.milestone.title, milestone_date: now.split('T')[0],
      description: requested.outcome_details, milestone_type: 'custom', created_by: context.actor_member_id,
    }).select('id').maybeSingle();
    if (milestone && milestone.error === null && milestone.data && milestone.data.id === milestoneId) milestoneOutcome = 'created';
    else logger.error('Failed to confirm the milestone created on agent container completion', { containerId, proposalId });
  } catch (err) {
    logger.error('Failed to auto-create milestone on agent container completion', { containerId, proposalId, error: err?.message });
  }
  try {
    const participants = await supabaseAdmin.from('container_participants').select('workspace_member_id').eq('container_id', containerId);
    const recipientIds = participants && participants.error === null && Array.isArray(participants.data)
      ? participants.data.map((participant) => participant.workspace_member_id).filter(Boolean) : [];
    if (recipientIds.length > 0) {
      await notification.send({ type: 'container_completed', workspaceId, recipientIds, referenceType: 'container', referenceId: containerId,
        variables: { container: context.container.name } });
    }
  } catch (err) {
    logger.error('Failed to notify participants of agent container completion', { containerId, proposalId, error: err?.message });
  }
  return { ...certified.data, milestone: { milestone_id: milestoneId, outcome: milestoneOutcome } };
}

const containerDeletionUnavailable = () => new AppError('Container deletion information is unavailable. Please try again.', 503, 'CONTAINER_DELETION_UNAVAILABLE');
const DELETION_UNSETTLED_ENTRY_STATUSES = Object.freeze(['pending', 'proof_uploaded', 'disputed']);

/**
 * Fresh admin authority, eligibility and server-counted effects for deleting one explicitly selected container.
 * The paid-entry restriction (any confirmed or resolved ledger entry) is read last, immediately before a
 * caller acts on the result, to keep the window between the check and the write as small as possible.
 */
async function getContainerDeletionContext({ workspaceId, containerId, callerId, userId }) {
  if (!containerDeletionCallerSchema.safeParse({ workspaceId, containerId, callerId, userId }).success) {
    throw new ValidationError('Invalid container deletion context');
  }
  const read = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw containerDeletionUnavailable(); }
    if (!response || response.error || !Object.prototype.hasOwnProperty.call(response, 'data')) throw containerDeletionUnavailable();
    return response.data ?? null;
  };
  const countOf = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw containerDeletionUnavailable(); }
    if (!response || response.error || !Number.isInteger(response.count) || response.count < 0) throw containerDeletionUnavailable();
    return response.count;
  };
  const actor = await read(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, display_name, updated_at, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (actor && !disputeRaiseMemberRowSchema.safeParse(actor).success) throw containerDeletionUnavailable();
  if (!actor || actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Only an active workspace admin can delete containers');
  }
  const row = await read(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, enable_tasks, updated_at, deleted_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!row) throw new NotFoundError('Container not found');
  const parsed = containerDeletionReadRowSchema.safeParse(row);
  if (!parsed.success || parsed.data.id !== containerId || parsed.data.workspace_id !== workspaceId) throw containerDeletionUnavailable();
  const participantCount = await countOf(() => supabaseAdmin.from('container_participants')
    .select('id', { count: 'exact', head: true }).eq('container_id', containerId));
  const taskCount = await countOf(() => supabaseAdmin.from('container_tasks')
    .select('id', { count: 'exact', head: true }).eq('container_id', containerId).is('deleted_at', null));
  const ledgerEntryCount = await countOf(() => supabaseAdmin.from('ledger_entries')
    .select('id', { count: 'exact', head: true }).eq('container_id', containerId));
  const unsettledCount = await countOf(() => supabaseAdmin.from('ledger_entries')
    .select('id', { count: 'exact', head: true }).eq('container_id', containerId).in('status', DELETION_UNSETTLED_ENTRY_STATUSES));
  const paidCount = await countOf(() => supabaseAdmin.from('ledger_entries')
    .select('id', { count: 'exact', head: true }).eq('container_id', containerId).in('status', PAID_STATUSES));
  if (paidCount > 0) throw new BusinessRuleError('Cannot delete a container with confirmed (or resolved) ledger entries');
  const selected = containerDeletionContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    container: { container_id: parsed.data.id, name: parsed.data.name, container_type: parsed.data.container_type, status: parsed.data.status,
      enable_money: parsed.data.enable_money, enable_tasks: parsed.data.enable_tasks, updated_at: parsed.data.updated_at },
    effects: { participant_count: participantCount, task_count: taskCount, ledger_entry_count: ledgerEntryCount,
      unsettled_entry_count: unsettledCount, paid_entry_count: paidCount },
  });
  if (!selected.success) throw containerDeletionUnavailable();
  return selected.data;
}

/**
 * Soft-deletes exactly the reviewed container version with one conditional update (deleted_at only). The paid-entry
 * restriction is re-read just before the write. Zero matched rows prove nothing was written (stale); any error,
 * unverifiable result or failed required audit is uncertain and never retried. Tasks, ledger entries, participants,
 * proofs and audit history are never touched. updated_at is set by a database trigger and is not compared with the
 * application clock; deleted_at is ours and must match it exactly.
 */
async function deleteReviewedContainer({ workspaceId, containerId, expected, parameters, actorCtx, proposalId }) {
  const reviewed = reviewedContainerDeletionSchema.safeParse({ userId: actorCtx?.actorUserId, proposalId, expected, parameters });
  if (!reviewed.success || reviewed.data.expected.workspace_id !== workspaceId || actorCtx?.workspaceId !== workspaceId
      || reviewed.data.expected.container.container_id !== containerId || reviewed.data.parameters.container_id !== containerId
      || reviewed.data.expected.actor_member_id !== actorCtx?.actorMemberId) {
    throw new ValidationError('Valid reviewed container deletion details are required');
  }
  const { expected: context, userId } = reviewed.data;
  let current;
  try {
    current = await getContainerDeletionContext({ workspaceId, containerId, callerId: context.actor_member_id, userId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed container deletion is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(context)) throw new ConflictError('The container changed since review');

  const now = new Date().toISOString();
  let response;
  try {
    response = await supabaseAdmin.from('containers')
      .update({ deleted_at: now, updated_at: now })
      .eq('id', containerId).eq('workspace_id', workspaceId)
      .eq('status', context.container.status).eq('updated_at', context.container.updated_at).is('deleted_at', null)
      .select('id, status, deleted_at, updated_at').maybeSingle();
  } catch { throw containerDeletionUnavailable(); }
  if (response && response.error === null && response.data === null) {
    throw new ConflictError('The container changed and can no longer be deleted');
  }
  const row = response?.error === null ? response.data : undefined;
  const certified = containerDeletionResultSchema.safeParse(row && typeof row === 'object'
    ? { container_id: row.id, status: row.status, deleted_at: row.deleted_at, updated_at: row.updated_at } : undefined);
  if (!certified.success || certified.data.container_id !== containerId || certified.data.status !== context.container.status
      || Date.parse(certified.data.deleted_at) !== Date.parse(now)
      || !(Date.parse(certified.data.updated_at) > Date.parse(context.container.updated_at))) {
    throw containerDeletionUnavailable();
  }
  try {
    await audit.log({ ...actorCtx, workspaceId, action: AUDIT_ACTIONS.CONTAINER_DELETED, targetType: 'container', targetId: containerId,
      required: true, metadata: { agent_initiated: true, proposal_id: proposalId, previous_status: context.container.status,
        participant_count: context.effects.participant_count, task_count: context.effects.task_count,
        ledger_entry_count: context.effects.ledger_entry_count, unsettled_entry_count: context.effects.unsettled_entry_count } });
  } catch { throw containerDeletionUnavailable(); }
  return certified.data;
}

const containerUpdateUnavailable = () => new AppError('Container update information is unavailable. Please try again.', 503, 'CONTAINER_UPDATE_UNAVAILABLE');
const CONTAINER_UPDATE_READ_COLUMNS = 'id, workspace_id, name, subtitle, description, container_type, status, event_date, event_type, event_type_category, recurrence_start, recurrence_end, carry_forward_unpaid, budget_target, budget_currency, public_show_names, enable_money, enable_tasks, updated_at, deleted_at';

/** Fresh admin authority, base currency and editable snapshot for one explicitly selected container. */
async function getContainerUpdateContext({ workspaceId, containerId, callerId, userId }) {
  if (!containerUpdateCallerSchema.safeParse({ workspaceId, containerId, callerId, userId }).success) {
    throw new ValidationError('Invalid container update context');
  }
  const read = async (operation) => {
    let response;
    try { response = await operation(); } catch { throw containerUpdateUnavailable(); }
    if (!response || response.error || !Object.prototype.hasOwnProperty.call(response, 'data')) throw containerUpdateUnavailable();
    return response.data ?? null;
  };
  const actor = await read(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, display_name, updated_at, deleted_at')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (actor && !disputeRaiseMemberRowSchema.safeParse(actor).success) throw containerUpdateUnavailable();
  if (!actor || actor.id !== callerId || actor.workspace_id !== workspaceId || actor.user_id !== userId
      || actor.role !== 'admin' || actor.is_active !== true || actor.is_proxy !== false || actor.deleted_at !== null) {
    throw new ForbiddenError('Only an active workspace admin can update containers');
  }
  const row = await read(() => supabaseAdmin.from('containers').select(CONTAINER_UPDATE_READ_COLUMNS)
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!row) throw new NotFoundError('Container not found');
  const workspaceRow = await read(() => supabaseAdmin.from('workspaces').select('id, base_currency, deleted_at')
    .eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  const workspace = containerUpdateWorkspaceRowSchema.safeParse(workspaceRow);
  const parsed = containerUpdateReadRowSchema.safeParse(row);
  if (!workspace.success || workspace.data.id !== workspaceId
      || !parsed.success || parsed.data.id !== containerId || parsed.data.workspace_id !== workspaceId) {
    throw containerUpdateUnavailable();
  }
  if (parsed.data.status !== 'active') throw new BusinessRuleError('Only active containers can be updated');
  const { id, workspace_id: _workspaceId, deleted_at: _deletedAt, ...fields } = parsed.data;
  const selected = containerUpdateContextSchema.safeParse({
    workspace_id: workspaceId, actor_member_id: callerId, member_role: 'admin',
    workspace_base_currency: workspace.data.base_currency,
    container: { container_id: id, ...fields, event_type_category: fields.event_type_category ?? 'other' },
  });
  if (!selected.success) throw containerUpdateUnavailable();
  return selected.data;
}

/**
 * Applies exactly the reviewed change set to exactly the reviewed container version
 * with one conditional update on status and updated_at. Zero matched rows prove
 * nothing was written (stale); any error or unverifiable result is uncertain and
 * is never retried.
 */
async function updateReviewedContainer({ workspaceId, containerId, expected, changes, actorCtx, proposalId, now = new Date() }) {
  const reviewed = containerUpdateContextSchema.safeParse(expected);
  const requested = containerUpdateChangesSchema.safeParse(changes);
  if (!reviewed.success || !requested.success || reviewed.data.workspace_id !== workspaceId
      || reviewed.data.container.container_id !== containerId) {
    throw new ValidationError('Valid reviewed container update details are required');
  }
  const { container_id: _id, ...currentFields } = reviewed.data.container;
  let expectedChanges;
  try {
    const { budget_currency: _derived, ...fields } = requested.data;
    expectedChanges = containerUpdateChanges(reviewed.data, fields);
  } catch { throw new ValidationError('Valid reviewed container update details are required'); }
  if (JSON.stringify(expectedChanges) !== JSON.stringify(requested.data)) {
    throw new ValidationError('Valid reviewed container update details are required');
  }
  if (recurrenceEndIsInPast(expectedChanges.recurrence_end ?? null, now)) {
    throw new ConflictError('The pool end date is now in the past');
  }
  const changedFields = CONTAINER_UPDATE_CHANGE_FIELDS.filter((field) => expectedChanges[field] !== undefined);
  let response;
  try {
    response = await supabaseAdmin.from('containers')
      .update({ ...expectedChanges, updated_at: now.toISOString() })
      .eq('id', containerId).eq('workspace_id', workspaceId)
      .eq('status', 'active').eq('updated_at', currentFields.updated_at)
      .is('deleted_at', null).select(['id', 'status', 'updated_at', ...changedFields].join(', ')).maybeSingle();
  } catch { throw containerUpdateUnavailable(); }
  if (response && response.error === null && response.data === null) {
    throw new ConflictError('The container changed and can no longer be updated');
  }
  const row = containerUpdateRowSchema.safeParse(response?.error === null ? response.data : undefined);
  if (!row.success || row.data.id !== containerId
      || !changedFields.every((field) => JSON.stringify(row.data[field] ?? null) === JSON.stringify(expectedChanges[field]))) {
    throw containerUpdateUnavailable();
  }
  try {
    await audit.log({ ...actorCtx, workspaceId, action: AUDIT_ACTIONS.CONTAINER_SETTINGS_CHANGED, targetType: 'container',
      targetId: containerId, required: true, metadata: { fields: changedFields, agent_initiated: true, proposal_id: proposalId } });
  } catch { throw containerUpdateUnavailable(); }
  const result = containerUpdateResultSchema.safeParse({ container_id: row.data.id, changes: expectedChanges, updated_at: row.data.updated_at });
  if (!result.success) throw containerUpdateUnavailable();
  return result.data;
}

async function generatePublicLink({ workspaceId, containerId }) {
  const token = generatePublicToken();

  const { data, error } = await supabaseAdmin
    .from('containers')
    .update({ public_token: token, updated_at: new Date().toISOString() })
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .select('public_token')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Container not found');

  return { public_url: `${process.env.FRONTEND_URL}/event/${token}`, public_token: token };
}

async function deleteContainer({ workspaceId, containerId, actorCtx }) {
  // `error` checked explicitly on the guard that prevents deleting a
  // container with confirmed money movements.
  const { count, error: countErr } = await supabaseAdmin
    .from('ledger_entries').select('*', { count: 'exact', head: true }).eq('container_id', containerId).in('status', PAID_STATUSES);

  if (countErr) throw new Error(countErr.message);
  if (count > 0) throw new BusinessRuleError('Cannot delete a container with confirmed (or resolved) ledger entries');

  const { error: deleteErr } = await supabaseAdmin
    .from('containers').update({ deleted_at: new Date().toISOString() }).eq('id', containerId).eq('workspace_id', workspaceId);

  if (deleteErr) throw new Error(deleteErr.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_DELETED, targetType: 'container', targetId: containerId });
}

async function restoreContainer({ workspaceId, containerId, actorCtx }) {
  const { data, error } = await supabaseAdmin
    .from('containers')
    .update({ deleted_at: null, updated_at: new Date().toISOString() })
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .not('deleted_at', 'is', null)
    .select()
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('No soft-deleted container found with this ID');

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_RESTORED, targetType: 'container', targetId: containerId });

  return data;
}

async function getSummary({ workspaceId, containerId, isAdmin, callerId }) {
  const { data: container, error: cErr } = await supabaseAdmin
    .from('containers')
    .select('id, name, status, budget_target, budget_currency, enable_money')
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();

  if (cErr) throw new Error(cErr.message);
  if (!container) throw new NotFoundError('Container not found');

  const { data: participants, error: pErr } = await supabaseAdmin
    .from('container_participants')
    .select(`
      id, role, money_enabled, workspace_member_id, added_by,
      workspace_members!container_participants_workspace_member_id_fkey (
        display_name, is_proxy
      ),
      contributor_targets(
        target_amount, target_currency, due_date, is_current, cycle_id
      )
    `)
    .eq('container_id', containerId);

  if (pErr) throw new Error(pErr.message);

  const { data: ledger, error: lErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('contributor_id, base_amount, status')
    .eq('container_id', containerId);

  if (lErr) throw new Error(lErr.message);

  const shapedParticipants = (participants || []).map((p) => {
    const member        = p.workspace_members;
    const currentTarget = (p.contributor_targets || []).find((t) => t.is_current && t.cycle_id === null);
    const entries       = (ledger || []).filter((le) => le.contributor_id === p.workspace_member_id);
    const confirmed     = entries.filter((le) => PAID_STATUSES.includes(le.status)).reduce((s, le) => s + parseFloat(le.base_amount || 0), 0);
    const pending       = entries.filter((le) => ['pending', 'proof_uploaded'].includes(le.status)).reduce((s, le) => s + parseFloat(le.base_amount || 0), 0);
    const target        = parseFloat(currentTarget?.target_amount || 0);
    const outstanding   = Math.max(0, target - confirmed);

    let status = 'no_target';
    if (target > 0) {
      if (confirmed >= target) status = 'paid';
      else if (confirmed > 0)  status = 'partial';
      else if (currentTarget?.due_date && new Date(currentTarget.due_date) < new Date()) status = 'overdue';
      else status = 'pending';
    }

    const full = {
      member_id:           p.workspace_member_id,
      display_name:        member?.display_name,
      is_proxy:            member?.is_proxy,
      role:                p.role,
      status,
      current_target:      currentTarget ? { amount: currentTarget.target_amount, currency: currentTarget.target_currency, due_date: currentTarget.due_date } : null,
      confirmed_paid_base: confirmed,
      pending_paid_base:   pending,
      outstanding_base:    outstanding,
    };

    if (!isAdmin && p.workspace_member_id !== callerId) {
      return { member_id: p.workspace_member_id, display_name: member?.display_name, is_proxy: member?.is_proxy, role: p.role, status };
    }
    return full;
  });

  const totalExpected  = shapedParticipants.reduce((s, p) => s + parseFloat(p.current_target?.amount || 0), 0);
  const totalConfirmed = shapedParticipants.reduce((s, p) => s + (p.confirmed_paid_base || 0), 0);
  const totalPending   = shapedParticipants.reduce((s, p) => s + (p.pending_paid_base   || 0), 0);
  const progressPct    = totalExpected > 0 ? Math.round((totalConfirmed / totalExpected) * 100) : null;

  return {
    container,
    total_expected_base:  totalExpected,
    total_confirmed_base: totalConfirmed,
    total_pending_base:   totalPending,
    progress_pct:         progressPct,
    participants:         shapedParticipants,
  };
}

async function listCycles({ workspaceId, containerId, statusFilter, page, perPage, offset }) {
  // Cycles have no workspace_id of their own. Check their parent before
  // querying them; callers still enforce the route/tool's admin permission.
  const { data: container, error: containerError } = await supabaseAdmin
    .from('containers')
    .select('id')
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();
  if (containerError) throw new AppError('Billing cycles are unavailable. Please try again.', 503, 'CYCLES_UNAVAILABLE');
  if (!container) throw new NotFoundError('Container not found');

  let query = supabaseAdmin.from('container_cycles').select('*', { count: 'exact' }).eq('container_id', containerId).order('cycle_number', { ascending: false }).range(offset, offset + perPage - 1);
  if (statusFilter) query = query.eq('status', statusFilter);

  const { data, error, count } = await query;
  if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) {
    throw new AppError('Billing cycles are unavailable. Please try again.', 503, 'CYCLES_UNAVAILABLE');
  }

  return { cycles: data, count };
}

async function generateOutcomeFileUploadUrl({ workspaceId, containerId, filename, contentType, fileSize }) {
  return generateUploadUrl({ workspaceId, folder: `outcome/${containerId}`, filename, contentType, fileSize, fileType: 'outcome_file' });
}

async function generateCoverPhotoUploadUrl({ workspaceId, containerId, filename, contentType, fileSize }) {
  return generateUploadUrl({ workspaceId, folder: `covers/${containerId}`, filename, contentType, fileSize, fileType: 'cover_photo' });
}

async function getPublicContainer({ publicToken }) {
  const { data: container, error } = await supabaseAdmin
    .from('containers')
    .select('*, workspaces!containers_workspace_id_fkey(name)')
    .eq('public_token', publicToken)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!container) throw new NotFoundError('Public page not found');

  const { data: ledger } = await supabaseAdmin
    .from('ledger_entries').select('base_amount').eq('container_id', container.id).in('status', PAID_STATUSES);

  const total       = (ledger || []).reduce((s, le) => s + parseFloat(le.base_amount || 0), 0);
  const progressPct = container.budget_target ? Math.round((total / container.budget_target) * 100) : null;

  const response = {
    name:                 container.name,
    subtitle:             container.subtitle,
    event_date:           container.event_date,
    budget_target:        container.budget_target,
    budget_currency:      container.budget_currency,
    total_confirmed_base: total,
    progress_pct:         progressPct,
    workspace_name:       container.workspaces?.name,
  };

  if (container.public_show_names) {
    const { data: participants } = await supabaseAdmin
      .from('container_participants')
      .select('workspace_member_id, workspace_members(display_name), contributor_targets(target_amount, is_current)')
      .eq('container_id', container.id)
      .eq('exclude_from_public', false)
      .eq('money_enabled', true);

    response.contributors = (participants || []).map((p) => {
      const paidAmount = (ledger || []).filter((le) => le.contributor_id === p.workspace_member_id).reduce((s, le) => s + parseFloat(le.base_amount || 0), 0);
      const target     = parseFloat((p.contributor_targets || []).find((t) => t.is_current)?.target_amount || 0);
      return { display_name: p.workspace_members?.display_name, status: paidAmount >= target ? 'paid' : 'pending' };
    });
  }

  return response;
}

module.exports = {
  listContainers,
  getContainerCreationContext,
  createContainer,
  getContainer,
  updateContainer,
  completeContainer,
  convertToRecurring,
  archiveContainer,
  getContainerArchiveContext,
  archiveReviewedContainer,
  getContainerCompletionContext,
  completeReviewedContainer,
  getContainerDeletionContext,
  deleteReviewedContainer,
  getContainerUpdateContext,
  updateReviewedContainer,
  generatePublicLink,
  deleteContainer,
  restoreContainer,
  getSummary,
  listCycles,
  generateOutcomeFileUploadUrl,
  generateCoverPhotoUploadUrl,
  getPublicContainer,
};
