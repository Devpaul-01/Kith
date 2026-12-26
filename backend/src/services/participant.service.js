// src/services/participant.service.js
//
// Preserves the batch-validate/batch-upsert pattern and the atomic
// set_contributor_target_atomic RPC usage.

const { supabaseAdmin }      = require('../config/supabase');
const { NotFoundError, BusinessRuleError, ConflictError } = require('../utils/errors');
const audit = require('./audit.service');
const auditSubject = require('./audit-subject');
const logger = require('../utils/logger');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { PAID_STATUSES, PENDING_STATUSES } = require('../constants/ledger-status');
const { toMoney } = require('../utils/money');
const { sumCredits } = require('../utils/ledger-math');
const { resolveCurrency } = require('../utils/workspace-currency');
const { selectAll } = require('../utils/select-all');
const { ensureCycleTargets } = require('./cycle_generation.service');

// In a recurring pool a base target must also reach the cycles that already
// exist, otherwise the member shows as "skipped" until the next cycle is created.
async function syncCycleTargets(containerId) {
  try {
    await ensureCycleTargets(containerId);
  } catch (err) {
    logger.error('Failed to sync per-cycle targets', { containerId, error: err.message });
  }
}

// Every participant-scoped endpoint must resolve the participant THROUGH its
// container. The service-role client bypasses RLS, so a lookup by participant id
// alone would let an admin of one workspace read another workspace's rows (EP-02).
// (The container itself is already proven to belong to the URL's workspace by
// middleware/containerScope.js.)
async function loadParticipantInContainer(containerId, participantId, columns = '*') {
  const { data, error } = await supabaseAdmin
    .from('container_participants')
    .select(columns)
    .eq('id', participantId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Participant not found');
  return data;
}

// .in() puts the ids in the request URL, so a large group is looked up in slices
// that stay under proxy header limits.
const ID_CHUNK_SIZE = 100;

// Returns the subset of `memberIds` that are live members of `workspaceId`.
async function filterWorkspaceMembers(workspaceId, memberIds) {
  const live = new Set();
  for (let i = 0; i < memberIds.length; i += ID_CHUNK_SIZE) {
    const { data, error } = await supabaseAdmin
      .from('workspace_members')
      .select('id')
      .eq('workspace_id', workspaceId)
      .in('id', memberIds.slice(i, i + ID_CHUNK_SIZE))
      .is('deleted_at', null);

    if (error) throw new Error(error.message);
    for (const m of data || []) live.add(m.id);
  }
  return live;
}

async function listParticipants({ containerId }) {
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

async function addParticipants({ workspaceId, containerId, participants, actorMemberId, actorCtx, baseCurrency }) {
  const { data: container, error: containerError } = await supabaseAdmin
    .from('containers')
    .select('enable_money, enable_tasks, status, recurrence_cadence')
    .eq('id', containerId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();

  if (containerError) throw new Error(containerError.message);
  if (!container) throw new NotFoundError('Container not found');

  if (container.status !== 'active') {
    throw new BusinessRuleError('Cannot add participants to a completed or archived container');
  }

  const validMemberIds = await filterWorkspaceMembers(workspaceId, participants.map(p => p.workspace_member_id));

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
      const targetCurrency = await resolveCurrency(p.target.currency, workspaceId, baseCurrency);

      const { error: targetError } = await supabaseAdmin
        .from('contributor_targets')
        .insert({
          container_participant_id: insertedRow.id,
          container_id:             containerId,
          workspace_member_id:      p.workspace_member_id,
          target_amount:            p.target.amount,
          target_currency:          targetCurrency,
          due_date:                 p.target.due_date || null,
          set_by:                   actorMemberId,
        });

      if (targetError) {
        logger.error('Failed to create contributor target during addParticipants', {
          containerId, memberId: p.workspace_member_id, error: targetError.message,
        });
      }
    }

    if (container.recurrence_cadence && container.enable_money) await syncCycleTargets(containerId);
  }

  await audit.log({
    ...actorCtx,
    action: AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED,
    targetType: 'container',
    targetId: containerId,
    metadata: {
      container_name: container.name,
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

async function addParticipantsFromGroup({ workspaceId, containerId, groupId, moneyEnabled, tasksEnabled, actorMemberId, actorCtx }) {
  const { data: container, error: containerErr } = await supabaseAdmin.from('containers').select('*').eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();
  if (containerErr) throw new Error(containerErr.message);
  if (!container) throw new NotFoundError('Container not found');

  if (container.status !== 'active') {
    throw new BusinessRuleError('Cannot add participants to a completed or archived container');
  }

  // EP-01: the group must belong to THIS workspace. A group id is not a secret
  // (it appears in URLs and responses), and the service-role client bypasses RLS,
  // so ownership has to be proven here. A foreign group is a plain 404, the same
  // answer as for a group that does not exist.
  const { data: group, error: groupErr } = await supabaseAdmin
    .from('groups')
    .select('id, name')
    .eq('id', groupId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (groupErr) throw new Error(groupErr.message);
  if (!group) throw new NotFoundError('Group not found');

  // Paged: a group can outgrow the 1,000 rows PostgREST returns per response.
  const { data: groupMembers, error: gmErr } = await selectAll(() => supabaseAdmin
    .from('group_members')
    .select('workspace_member_id')
    .eq('group_id', groupId));

  if (gmErr) throw new Error(gmErr.message);

  // Defence in depth: only live members of this workspace may be imported, even if
  // a group_members row somehow points at a member of another workspace.
  const liveMemberIds = await filterWorkspaceMembers(workspaceId, (groupMembers || []).map((gm) => gm.workspace_member_id));

  const rows = (groupMembers || [])
    .filter((gm) => liveMemberIds.has(gm.workspace_member_id))
    .map((gm) => ({
      container_id:        containerId,
      workspace_member_id: gm.workspace_member_id,
      money_enabled:       container.enable_money ? (moneyEnabled ?? false) : false,
      tasks_enabled:       tasksEnabled ?? false,
      added_by:            actorMemberId,
    }));

  let added = 0, skipped = 0;

  if (rows.length) {
    // Counted by the database: returned rows are capped, so their length is not.
    const { count, error } = await supabaseAdmin
      .from('container_participants')
      .upsert(rows, { onConflict: 'container_id,workspace_member_id', ignoreDuplicates: true, count: 'exact' });

    if (error) throw new Error(error.message);

    added   = count ?? 0;
    skipped = rows.length - added;
  }

  // Same entry addParticipants writes, plus where the people came from. Removed
  // members still linked to the group are not part of it, so are not counted.
  await audit.log({
    ...actorCtx,
    action: AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED,
    targetType: 'container',
    targetId: containerId,
    metadata: {
      added_count: added,
      skipped_already_present: skipped,
      source_group_id: groupId,
      group_name: group.name,
    },
  });

  return { added, skipped };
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
  const participant = await loadParticipantInContainer(containerId, participantId);

  // EP-12a: removing a participant detaches their ledger history from the container
  // view. Block it while ANY of their money is still live: confirmed/resolved (credit),
  // pending/proof_uploaded (awaiting the admin) or disputed (in review). Only reversed
  // (rejected) entries may remain. The admin must confirm, reject or resolve first.
  const { count, error: countErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('*', { count: 'exact', head: true })
    .eq('container_id', containerId)
    .eq('contributor_id', participant.workspace_member_id)
    .in('status', [...PAID_STATUSES, ...PENDING_STATUSES, 'disputed']);
  if (countErr) throw new Error(countErr.message);
  if (count > 0) {
    throw new BusinessRuleError('Cannot remove a participant who has ledger entries (confirmed, pending or disputed). Confirm, reject or resolve them first.');
  }

  await supabaseAdmin.from('container_participants').delete().eq('id', participantId).eq('container_id', containerId);
}

async function setTarget({ workspaceId, containerId, participantId, amount, currency, due_date, actorMemberId, baseCurrency }) {
  const { data: participant } = await supabaseAdmin
    .from('container_participants')
    .select('*, containers!container_participants_container_id_fkey(enable_money, recurrence_cadence)')
    .eq('id', participantId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (!participant) throw new NotFoundError('Participant not found');
  if (!participant.containers?.enable_money) throw new BusinessRuleError('Container does not have money tracking enabled');

  const targetCurrency = await resolveCurrency(currency, workspaceId, baseCurrency);

  // Single atomic RPC instead of three sequential, non-transactional
  // writes.
  const { data: rpcResult, error } = await supabaseAdmin.rpc('set_contributor_target_atomic', {
    p_container_participant_id: participantId,
    p_container_id:             containerId,
    p_workspace_member_id:      participant.workspace_member_id,
    p_target_amount:             amount,
    p_target_currency:           targetCurrency,
    p_due_date:                  due_date || null,
    p_set_by:                    actorMemberId,
  });

  if (error) {
    // Two concurrent first-time target writes: the partial unique index rejects the loser.
    if (error.code === '23505') throw new ConflictError('A target was just set for this participant. Refresh and try again.');
    throw new Error(error.message);
  }

  if (participant.containers?.recurrence_cadence) await syncCycleTargets(containerId);

  return { target: rpcResult.new_target, previous_target: rpcResult.previous_target };
}

async function getTargetHistory({ containerId, participantId }) {
  // EP-02: prove the participant belongs to this container before reading its history.
  await loadParticipantInContainer(containerId, participantId, 'id');

  const { data, error } = await supabaseAdmin
    .from('contributor_targets')
    .select('*, set_by_member:workspace_members!set_by(display_name)')
    .eq('container_participant_id', participantId)
    .eq('container_id', containerId)
    .order('set_at', { ascending: false });

  if (error) throw new Error(error.message);

  return (data || []).map((t) => ({ ...t, set_by_name: t.set_by_member?.display_name, set_by_member: undefined }));
}

async function getCycleTargets({ containerId, participantId }) {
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
    .from('ledger_entries').select('cycle_id, base_amount, status, entry_type').eq('contributor_id', participant.workspace_member_id).eq('container_id', containerId).in('status', PAID_STATUSES);

  const result = (cycles || []).map((c) => {
    const target    = (cycleTargets || []).find((ct) => ct.cycle_id === c.id);
    const confirmed = sumCredits((ledger || []).filter((le) => le.cycle_id === c.id));
    const tAmount   = toMoney(target?.target_amount);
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

// (workspace ownership of containerId is enforced by middleware/containerScope.js)
async function overrideCycle({ workspaceId, containerId, cycleId, data, actorMemberId, actorCtx, baseCurrency }) {
  const { data: cycle } = await supabaseAdmin.from('container_cycles').select('*').eq('id', cycleId).eq('container_id', containerId).maybeSingle();
  if (!cycle) throw new NotFoundError('Cycle not found');
  if (!['upcoming','open'].includes(cycle.status)) throw new BusinessRuleError('Can only override upcoming or open cycles');

  if (data.override_type === 'skip_member'   && !data.member_id)  throw new BusinessRuleError('member_id required for skip_member override');
  if (data.override_type === 'adjust_target' && !data.member_id)  throw new BusinessRuleError('member_id required for adjust_target override');
  if (data.override_type === 'adjust_target' && !data.new_target) throw new BusinessRuleError('new_target required for adjust_target override');

  // EP-03: a member-level override may only reference a participant of THIS container
  // (which also proves the member belongs to this workspace). A pool-wide pause
  // carries no member, so any member_id sent with it is ignored.
  if (data.override_type === 'pause_pool') {
    data = { ...data, member_id: null };
  } else {
    const { data: participantRow, error: memberErr } = await supabaseAdmin
      .from('container_participants')
      .select('id')
      .eq('container_id', containerId)
      .eq('workspace_member_id', data.member_id)
      .maybeSingle();

    if (memberErr) throw new Error(memberErr.message);
    if (!participantRow) throw new NotFoundError('Participant not found in this container');
  }

  // EP-05/06: one transaction records the override AND changes the member's real cycle
  // target (and, for pause_pool, skips the cycle). It also refuses a skip that would hide
  // money already recorded for, or carried into, the cycle.
  const newCurrency = data.new_currency ? await resolveCurrency(data.new_currency, workspaceId, baseCurrency) : null;
  const { data: result, error } = await supabaseAdmin.rpc('apply_cycle_override_atomic', {
    p_container_id:  containerId,
    p_cycle_id:      cycleId,
    p_override_type: data.override_type,
    p_member_id:     data.member_id || null,
    p_new_target:    data.new_target || null,
    p_new_currency:  newCurrency,
    p_reason:        data.reason || null,
    p_created_by:    actorMemberId,
  });

  if (error) {
    const text = `${error.code || ''} ${error.message || ''}`;
    if (/KT404/.test(text)) throw new NotFoundError(error.message);
    if (/KT409/.test(text)) throw new ConflictError(error.message);
    if (/KT422/.test(text)) throw new BusinessRuleError(error.message);
    throw new Error(error.message);
  }
  const override = result?.override;

  const [overrideContainerName, overrideMemberName] = await Promise.all([auditSubject.containerName(containerId), auditSubject.memberName(data.member_id)]);
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CYCLE_OVERRIDE_APPLIED, targetType: 'container_cycle', targetId: cycleId, metadata: { override_type: data.override_type, container_name: overrideContainerName, member_name: overrideMemberName } });

  return override;
}

module.exports = { listParticipants, addParticipants, addParticipantsFromGroup, updateParticipant, removeParticipant, setTarget, getTargetHistory, getCycleTargets, overrideCycle };
