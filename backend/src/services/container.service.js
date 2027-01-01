// src/services/container.service.js
//
// Container CRUD/lifecycle/summary/cycles/public-view logic. Preserves
// the fail-closed count-query guards, the atomic convert-to-recurring
// RPC, and all notification/audit orchestration.

const crypto = require('crypto');
const { supabaseAdmin }      = require('../config/supabase');
const { NotFoundError, BusinessRuleError, ConflictError, ValidationError } = require('../utils/errors');
const { generatePublicToken } = require('../utils/crypto');
const { generateUploadUrl, resolveStoredFile, verifyUploadedFile, withSignedFileUrls, downloadAvatarImage } = require('./storage.service');
const { storedAvatars, isAllowedExternalUrl } = require('./avatar.service');
const notification = require('./notification.service');
const audit        = require('./audit.service');
const { getQueue } = require('../queues');
const logger       = require('../utils/logger');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { getSort } = require('../utils/sorting');
const { PAID_STATUSES } = require('../constants/ledger-status');
const { sumMoney, toMoney, subtractMoney, compareMoney } = require('../utils/money');
const { resolveCurrency } = require('../utils/workspace-currency');
const { sumCredits, sumSpend } = require('../utils/ledger-math');
const { withCycleTotals } = require('./cycle_totals.service');
const { selectAll } = require('../utils/select-all');
const { todayInZone } = require('../utils/workspace-time');

async function listContainers({ workspaceId, typeFilter, statusFilter, sortQuery, includeDeleted }) {
  let query = supabaseAdmin
    .from('containers')
    .select('*, container_participants(id), ledger_entries(base_amount, status, entry_type)')
    .eq('workspace_id', workspaceId);

  // includeDeleted is only ever true for an admin's explicit "show deleted"
  // request (see container.controller.js) — everyone else always gets the
  // normal, non-deleted view, same as before this parameter existed.
  query = includeDeleted ? query.not('deleted_at', 'is', null) : query.is('deleted_at', null);

  if (typeFilter)   query = query.eq('container_type', typeFilter);
  if (statusFilter) query = query.eq('status', statusFilter);

  const { field: safeSort, ascending } = getSort(sortQuery, { allowed: ['created_at', 'name', 'event_date'], defaultField: 'created_at' });
  query = query.order(safeSort, { ascending });

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const containers = (data || []).map((c) => {
    const participants       = c.container_participants || [];
    const ledger             = c.ledger_entries        || [];
    const totalConfirmedBase = sumCredits(ledger.filter((le) => PAID_STATUSES.includes(le.status)));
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

async function createContainer({ workspaceId, data, actorMemberId, actorCtx, baseCurrency }) {
  // A budget is always in the workspace currency; the client's choice is ignored.
  const budgetCurrency = data.budget_target
    ? await resolveCurrency(data.budget_currency, workspaceId, baseCurrency)
    : null;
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
      budget_currency:      budgetCurrency,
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

async function getContainer({ workspaceId, containerId, callerMemberId }) {
  const { data: container, error } = await supabaseAdmin
    .from('containers')
    .select(`
      id, workspace_id, name, subtitle, description,
      container_type, status, enable_money, enable_tasks,
      event_date, event_type, event_type_category,
      budget_target, budget_currency,
      recurrence_cadence, recurrence_days, recurrence_start, recurrence_end,
      carry_forward_unpaid, auto_generate_cycles,
      public_token, public_show_names,
      outcome_details, outcome_files, cover_photos, converted_from_id,
      created_by, created_at, updated_at, completed_at, deleted_at,
      container_participants(id)
    `)
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!container) throw new NotFoundError('Container not found');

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

  cleanContainer.cover_photos  = await withSignedFileUrls(cleanContainer.cover_photos,  { workspaceId, folder: `covers/${containerId}` });
  cleanContainer.outcome_files = await withSignedFileUrls(cleanContainer.outcome_files, { workspaceId, folder: `outcome/${containerId}` });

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

async function updateContainer({ workspaceId, containerId, data, actorCtx, baseCurrency }) {
  const { data: current, error: fetchErr } = await supabaseAdmin
    .from('containers').select('*').eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!current) throw new NotFoundError('Container not found');

  // EP-26: an archived container is a closed record; renaming it or changing its budget
  // rewrites history. (Product decision: completed ones stay editable for outcome notes
  // and photos.)
  if (current.status === 'archived') throw new BusinessRuleError('Archived containers are read-only');

  // EP-21(f): the end date may not precede the start date already stored on the pool.
  if (data.recurrence_end && current.recurrence_start && String(data.recurrence_end).slice(0, 10) < String(current.recurrence_start).slice(0, 10)) {
    throw new ValidationError('End date must be on or after the start date', 'recurrence_end');
  }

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
  if (data.cover_photos !== undefined) {
    // EP-25: never store a client-chosen URL; rebuild it from a path inside this container's folder.
    updates.cover_photos = data.cover_photos.map((photo) => ({
      ...resolveStoredFile(photo, { workspaceId, folder: `covers/${containerId}` }),
      uploaded_at: photo.uploaded_at || new Date().toISOString(),
    }));
  }
  if (data.budget_currency !== undefined || data.budget_target) {
    const budgetTarget = data.budget_target !== undefined ? data.budget_target : current.budget_target;
    updates.budget_currency = budgetTarget
      ? await resolveCurrency(data.budget_currency, workspaceId, baseCurrency)
      : null;
  }

  if (!Object.keys(updates).length) return current;

  updates.updated_at = new Date().toISOString();

  const { data: container, error } = await supabaseAdmin
    .from('containers').update(updates).eq('id', containerId).select().single();

  if (error) throw new Error(error.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_SETTINGS_CHANGED, targetType: 'container', targetId: containerId, metadata: { container_name: container.name, fields: Object.keys(updates).filter((k) => k !== 'updated_at') } });

  return {
    ...container,
    cover_photos:  await withSignedFileUrls(container.cover_photos,  { workspaceId, folder: `covers/${containerId}` }),
    outcome_files: await withSignedFileUrls(container.outcome_files, { workspaceId, folder: `outcome/${containerId}` }),
  };
}

async function completeContainer({ workspaceId, containerId, data, actorCtx }) {
  const { data: container, error: fetchErr } = await supabaseAdmin
    .from('containers').select('*').eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!container) throw new NotFoundError('Container not found');
  if (container.status !== 'active') throw new BusinessRuleError('Only active containers can be completed');

  // EP-24: outcome files are rendered as links in every member's Timeline, so a stored
  // `javascript:` or off-site URL would run in their session. Rebuild each reference from
  // a path inside this container's own outcome folder, and check the uploaded bytes.
  const outcomeFiles = (data.outcome_files || []).map((file) => ({
    ...resolveStoredFile(file, { workspaceId, folder: `outcome/${containerId}` }),
    name:      file.name,
    size:      file.size,
    mime_type: file.mime_type,
  }));
  await Promise.all(outcomeFiles.map((file) => verifyUploadedFile(file.path, file.mime_type)));

  const now = new Date().toISOString();

  const { data: updated, error: updateErr } = await supabaseAdmin
    .from('containers')
    .update({ status: 'completed', completed_at: now, outcome_details: data.outcome_details || null, outcome_files: outcomeFiles, updated_at: now })
    .eq('id', containerId)
    // EP-14: the status check above is only a fast path. This conditional update is the
    // real guard: of several concurrent "complete" requests exactly one matches an
    // active row, so only one writes outcome data, milestone and notifications.
    .eq('status', 'active')
    .is('deleted_at', null)
    .select()
    .maybeSingle();

  if (updateErr) throw new Error(updateErr.message);
  if (!updated) throw new ConflictError('This container was already completed or changed. Refresh and try again.');

  // EP-17: no "<name> completed" milestone is created here any more. The Timeline already
  // lists every completed container (with its outcome and files), so the extra milestone
  // made each completed event appear twice.

  const { data: participants } = await supabaseAdmin
    .from('container_participants').select('workspace_member_id').eq('container_id', containerId);

  await notification.send({ type: 'container_completed', workspaceId, recipientIds: (participants || []).map((p) => p.workspace_member_id), referenceType: 'container', referenceId: containerId, variables: { container: container.name } });
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_COMPLETED, targetType: 'container', targetId: containerId, metadata: { container_name: container.name } });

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

  if (rpcErr) {
    // EP-15: the RPC (and a unique index behind it) allow one live conversion per event.
    if (/already been converted/.test(rpcErr.message || '') || rpcErr.code === '23505') {
      throw new ConflictError('This event has already been converted to a recurring pool.');
    }
    throw new Error(rpcErr.message);
  }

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

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_CONVERTED_TO_RECURRING, targetType: 'container', targetId: newContainer.id, metadata: { source_container_id: containerId, source_container_name: source.name, container_name: newContainer.name } });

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

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_ARCHIVED, targetType: 'container', targetId: containerId, metadata: { container_name: data.name } });

  return data;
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

// EP-20: an admin can switch the public page off. Nulling the token makes the old URL
// stop resolving immediately; generating a link again issues a NEW token.
async function revokePublicLink({ workspaceId, containerId, actorCtx }) {
  const { data, error } = await supabaseAdmin
    .from('containers')
    .update({ public_token: null, updated_at: new Date().toISOString() })
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .select('id, name')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Container not found');

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_PUBLIC_LINK_REVOKED, targetType: 'container', targetId: containerId, metadata: { container_name: data.name } });
  return { public_token: null };
}

async function deleteContainer({ workspaceId, containerId, actorCtx }) {
  // `error` checked explicitly on the guard that prevents deleting a
  // container with confirmed money movements.
  const { count, error: countErr } = await supabaseAdmin
    .from('ledger_entries').select('*', { count: 'exact', head: true }).eq('container_id', containerId).in('status', PAID_STATUSES);

  if (countErr) throw new Error(countErr.message);
  if (count > 0) throw new BusinessRuleError('Cannot delete a container with confirmed (or resolved) ledger entries');

  // The row comes back from the update so the entry can record which container this was.
  const { data: deleted, error: deleteErr } = await supabaseAdmin
    .from('containers').update({ deleted_at: new Date().toISOString() }).eq('id', containerId).eq('workspace_id', workspaceId).select('name').maybeSingle();

  if (deleteErr) throw new Error(deleteErr.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_DELETED, targetType: 'container', targetId: containerId, metadata: { container_name: deleted?.name || null } });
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

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTAINER_RESTORED, targetType: 'container', targetId: containerId, metadata: { container_name: data.name } });

  return data;
}

async function getSummary({ workspaceId, containerId, isAdmin, callerId, timezone }) {
  // Due dates are calendar dates: overdue starts the day AFTER, in the workspace's timezone.
  const today = todayInZone(timezone);
  const { data: container, error: cErr } = await supabaseAdmin
    .from('containers')
    .select('id, name, status, budget_target, budget_currency, enable_money, recurrence_cadence')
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

  const { data: ledger, error: lErr } = await selectAll(() => supabaseAdmin
    .from('ledger_entries')
    .select('contributor_id, base_amount, status, entry_type, cycle_id')
    .eq('container_id', containerId));

  if (lErr) throw new Error(lErr.message);

  // EP-08: a recurring pool is billed per cycle, so "expected" is what is DUE SO FAR
  // (open + closed cycles), not one cycle's amount compared with all-time payments.
  const isPool = Boolean(container.recurrence_cadence);
  let dueCycleIds = new Set();
  let carriedOut  = new Map();   // `${participantId}:${fromCycleId}` -> still-owed carried amount
  if (isPool) {
    const { data: cycles, error: cyErr } = await supabaseAdmin
      .from('container_cycles')
      .select('id, status')
      .eq('container_id', containerId)
      .in('status', ['open', 'closed']);
    if (cyErr) throw new Error(cyErr.message);
    dueCycleIds = new Set((cycles || []).map((c) => c.id));

    const { data: carries, error: cfErr } = await supabaseAdmin
      .from('cycle_carry_forwards')
      .select('container_participant_id, from_cycle_id, amount, released_amount')
      .eq('container_id', containerId);
    if (cfErr) throw new Error(cfErr.message);
    carriedOut = new Map((carries || []).map((cf) => [
      `${cf.container_participant_id}:${cf.from_cycle_id}`,
      Math.max(0, subtractMoney(cf.amount, cf.released_amount || 0)),
    ]));
  }
  const poolMath = new Map();   // participant id -> { expected, confirmed }

  const fullRows = (participants || []).map((p) => {
    const member        = p.workspace_members;
    const currentTarget = (p.contributor_targets || []).find((t) => t.is_current && t.cycle_id === null);
    const entries       = (ledger || []).filter((le) => le.contributor_id === p.workspace_member_id);
    // Exact cents (see utils/money.js): summing as doubles made a member who
    // paid 0.70 + 0.10 against a 0.80 target read as 'partial' instead of 'paid'.
    const pending       = sumCredits(entries.filter((le) => ['pending', 'proof_uploaded'].includes(le.status)));

    let confirmed, target, pastDue = false;
    if (isPool) {
      // Expected = per-cycle targets of every cycle that has started. A closed cycle's
      // shortfall was carried into the next cycle's target, so it is not counted twice.
      const dueTargets = (p.contributor_targets || []).filter((t) => t.is_current && t.cycle_id && dueCycleIds.has(t.cycle_id));
      target = sumMoney(dueTargets.map((t) => Math.max(0, subtractMoney(t.target_amount, carriedOut.get(`${p.id}:${t.cycle_id}`) || 0))));
      // Paid = confirmed credits against those same cycles (plus any legacy entry that
      // carries no cycle). Payments recorded on upcoming/skipped cycles are not "due" yet.
      confirmed = sumCredits(entries.filter((le) => PAID_STATUSES.includes(le.status) && (!le.cycle_id || dueCycleIds.has(le.cycle_id))));
      pastDue   = dueTargets.some((t) => t.due_date && t.due_date < today);
      poolMath.set(p.id, { expected: target, confirmed });
    } else {
      confirmed = sumCredits(entries.filter((le) => PAID_STATUSES.includes(le.status)));
      target    = toMoney(currentTarget?.target_amount);
      pastDue   = Boolean(currentTarget?.due_date && currentTarget.due_date < today);
    }
    const outstanding   = Math.max(0, subtractMoney(target, confirmed));

    let status = 'no_target';
    if (target > 0) {
      if (confirmed >= target) status = 'paid';
      else if (confirmed > 0)  status = 'partial';
      else if (pastDue)        status = 'overdue';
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

    return full;
  });

  // Group totals use the complete rows; what each viewer sees per person is
  // trimmed below, but the totals must be the same for everyone.
  const shapedParticipants = fullRows.map((full) => (
    !isAdmin && full.member_id !== callerId
      ? { member_id: full.member_id, display_name: full.display_name, is_proxy: full.is_proxy, role: full.role, status: full.status }
      : full
  ));

  const totalExpected  = isPool
    ? sumMoney([...poolMath.values()].map((m) => m.expected))
    : sumMoney(fullRows.map((p) => p.current_target?.amount));
  // Group totals come from the ledger itself, not from the (privacy-trimmed)
  // participant rows, so every member sees the same totals.
  const allLedger      = ledger || [];
  const totalConfirmed = sumCredits(allLedger.filter((le) => PAID_STATUSES.includes(le.status)));
  const totalPending   = sumCredits(allLedger.filter((le) => ['pending', 'proof_uploaded'].includes(le.status)));
  const totalSpent     = sumSpend(allLedger.filter((le) => PAID_STATUSES.includes(le.status)));
  // For pools, credit is capped per member so one member's overpayment cannot hide
  // another's arrears or push progress past 100%.
  const progressNumerator = isPool
    ? sumMoney([...poolMath.values()].map((m) => Math.min(m.confirmed, m.expected)))
    : totalConfirmed;
  const progressPct    = totalExpected > 0 ? Math.round((progressNumerator / totalExpected) * 100) : null;

  return {
    container,
    total_expected_base:  totalExpected,
    total_confirmed_base: totalConfirmed,
    total_pending_base:   totalPending,
    total_spent_base:     totalSpent,
    balance_base:         subtractMoney(totalConfirmed, totalSpent),
    progress_pct:         progressPct,
    participants:         shapedParticipants,
  };
}

async function listCycles({ containerId, statusFilter, perPage, offset }) {
  // E2E-09: newest-first paging buried the cycle that is open NOW under the distant
  // upcoming ones (a 3-day pool showed cycles 31..27 and never cycle 1). Without a status
  // filter the open cycle(s) are pinned to the top of the first page; the remaining cycles
  // keep their newest-first order and paging.
  const pinOpen = !statusFilter;

  let query = supabaseAdmin.from('container_cycles').select('*', { count: 'exact' }).eq('container_id', containerId).order('cycle_number', { ascending: false }).range(offset, offset + perPage - 1);
  if (statusFilter) query = query.eq('status', statusFilter);
  if (pinOpen) query = query.neq('status', 'open');

  const { data, error, count } = await query;
  if (error) throw new Error(error.message);

  let rows = data || [];
  if (pinOpen && offset === 0) {
    const { data: open, error: openErr } = await supabaseAdmin
      .from('container_cycles').select('*').eq('container_id', containerId).eq('status', 'open').order('cycle_number', { ascending: false });
    if (openErr) throw new Error(openErr.message);
    rows = [...(open || []), ...rows];
  }

  return { cycles: await withCycleTotals(rows), count: count || 0 };
}

async function generateOutcomeFileUploadUrl({ workspaceId, containerId, filename, contentType, fileSize }) {
  return generateUploadUrl({ workspaceId, folder: `outcome/${containerId}`, filename, contentType, fileSize, fileType: 'outcome_file' });
}

async function generateCoverPhotoUploadUrl({ workspaceId, containerId, filename, contentType, fileSize }) {
  return generateUploadUrl({ workspaceId, folder: `covers/${containerId}`, filename, contentType, fileSize, fileType: 'cover_photo' });
}

/**
 * Map of memberId -> short cache buster for contributors who have a picture. It changes when
 * the picture does, and reveals neither the storage path nor the user id inside it.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function publicPictureVersions(container, participants) {
  try {
    const stored = await storedAvatars(container.workspace_id, participants.map((p) => p.workspace_member_id));
    return new Map([...stored].map(([memberId, value]) => [
      memberId, crypto.createHash('sha256').update(value).digest('hex').slice(0, 12),
    ]));
  } catch (err) {
    logger.warn('Could not load public contributor pictures', { containerId: container.id, error: err.message });
    return new Map();
  }
}

/**
 * One contributor's picture for the public page. Every condition that puts the person's
 * name on that page is checked again here, so switching names off also withdraws pictures.
 * Returns { redirect } for a Google-hosted picture, else { buffer, contentType }.
 */
async function getPublicAvatar({ publicToken, participantId }) {
  const missing = () => new NotFoundError('Picture not found');
  if (!UUID_RE.test(participantId)) throw missing();

  const { data: container, error } = await supabaseAdmin
    .from('containers')
    .select('id, workspace_id, status, public_show_names')
    .eq('public_token', publicToken)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!container || container.status === 'archived' || !container.public_show_names) throw missing();

  const { data: participant, error: partErr } = await supabaseAdmin
    .from('container_participants')
    .select('workspace_member_id')
    .eq('id', participantId)
    .eq('container_id', container.id)
    .eq('exclude_from_public', false)
    .eq('money_enabled', true)
    .maybeSingle();
  if (partErr) throw new Error(partErr.message);
  if (!participant) throw missing();

  const stored = (await storedAvatars(container.workspace_id, [participant.workspace_member_id]))
    .get(participant.workspace_member_id);
  if (!stored) throw missing();
  if (isAllowedExternalUrl(stored)) return { redirect: stored };

  const image = await downloadAvatarImage(stored);
  if (!image) throw missing();
  return image;
}

async function getPublicContainer({ publicToken }) {
  const { data: container, error } = await supabaseAdmin
    .from('containers')
    .select('*, workspaces!containers_workspace_id_fkey(name, base_currency)')
    .eq('public_token', publicToken)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw new Error(error.message);
  // EP-20: an archived event is withdrawn from public view (deleted ones already are).
  if (!container || container.status === 'archived') throw new NotFoundError('Public page not found');

  const { data: ledger } = await selectAll(() => supabaseAdmin
    .from('ledger_entries').select('base_amount, contributor_id, entry_type').eq('container_id', container.id).in('status', PAID_STATUSES));

  const total       = sumCredits(ledger);
  const progressPct = container.budget_target ? Math.round((total / container.budget_target) * 100) : null;

  const response = {
    name:                 container.name,
    subtitle:             container.subtitle,
    event_date:           container.event_date,
    budget_target:        container.budget_target,
    // E2E-04b: the page must show the event's own currency, falling back to the workspace's.
    budget_currency:      container.budget_currency || container.workspaces?.base_currency || null,
    total_confirmed_base: total,
    progress_pct:         progressPct,
    workspace_name:       container.workspaces?.name,
  };

  if (container.public_show_names) {
    // EP-18: container_participants has two foreign keys to workspace_members
    // (workspace_member_id and added_by); an un-hinted embed is rejected by PostgREST
    // (PGRST201) and, with the error ignored, the list was always empty.
    const { data: participants, error: partErr } = await supabaseAdmin
      .from('container_participants')
      .select('id, workspace_member_id, workspace_members!container_participants_workspace_member_id_fkey(display_name), contributor_targets(target_amount, is_current)')
      .eq('container_id', container.id)
      .eq('exclude_from_public', false)
      .eq('money_enabled', true);

    if (partErr) throw new Error(partErr.message);

    const pictures = await publicPictureVersions(container, participants || []);

    response.contributors = (participants || []).map((p) => {
      const paidAmount = sumCredits((ledger || []).filter((le) => le.contributor_id === p.workspace_member_id));
      const target     = toMoney((p.contributor_targets || []).find((t) => t.is_current)?.target_amount);
      const version    = pictures.get(p.workspace_member_id);
      return {
        display_name: p.workspace_members?.display_name,
        status: compareMoney(paidAmount, target) >= 0 ? 'paid' : 'pending',
        // Relative to the API. Only present when there is a picture to fetch.
        ...(version && { avatar_path: `/v1/public/containers/${publicToken}/avatars/${p.id}?v=${version}` }),
      };
    });
  }

  return response;
}

module.exports = {
  listContainers,
  createContainer,
  getContainer,
  updateContainer,
  completeContainer,
  convertToRecurring,
  archiveContainer,
  generatePublicLink,
  revokePublicLink,
  deleteContainer,
  restoreContainer,
  getSummary,
  listCycles,
  generateOutcomeFileUploadUrl,
  generateCoverPhotoUploadUrl,
  getPublicContainer,
  getPublicAvatar,
};
