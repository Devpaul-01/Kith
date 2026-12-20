// src/services/cycle_lifecycle.service.js
//
// Preserves the per-participant target fix (each participant is sent
// their own cycle_started target amount, not participant #1's).

const { selectAll } = require('../utils/select-all');
const { supabaseAdmin } = require('../config/supabase');
const { getQueue }      = require('../queues');
const notification      = require('./notification.service');
const logger             = require('../utils/logger');
const { PAID_STATUSES }  = require('../constants/ledger-status');
const { subtractMoney } = require('../utils/money');
const { sumCredits } = require('../utils/ledger-math');
const { todayInZone, addDays, isValidTimeZone, DEFAULT_TIMEZONE } = require('../utils/workspace-time');

// A cycle boundary is a workspace-local calendar date. The job runs hourly and
// compares each cycle against ITS workspace's local "today" (RISK-004).
const tzOf = (row) => {
  const tz = row?.containers?.workspaces?.timezone;
  return isValidTimeZone(tz) ? tz : DEFAULT_TIMEZONE;
};

async function openDueCycles(utcToday, now = new Date()) {
  // Superset first (UTC+14 is the furthest ahead any workspace can be), then keep
  // only cycles whose start has really arrived in the workspace's own timezone.
  const { data: candidates } = await supabaseAdmin
    .from('container_cycles')
    .select('id, cycle_start, containers!container_cycles_container_id_fkey!inner(status, deleted_at, workspaces(timezone))')
    .eq('status', 'upcoming')
    // EP-10: only live, active pools. Archived, completed, cancelled and deleted pools
    // must not open cycles or send "cycle started" notices.
    .eq('containers.status', 'active')
    .is('containers.deleted_at', null)
    .lte('cycle_start', addDays(utcToday, 1));

  const dueIds = (candidates || [])
    .filter((c) => c.cycle_start <= todayInZone(tzOf(c), now))
    .map((c) => c.id);
  if (dueIds.length === 0) return 0;

  const { data: toOpen } = await supabaseAdmin
    .from('container_cycles')
    .update({ status: 'open' })
    .in('id', dueIds)
    .eq('status', 'upcoming')
    .select('id, container_id');

  for (const cycle of (toOpen || [])) {
    const { data: container } = await supabaseAdmin
      .from('containers')
      .select('workspace_id, name')
      .eq('id', cycle.container_id)
      .maybeSingle();

    if (!container) continue;

    const { data: participants } = await supabaseAdmin
      .from('container_participants')
      .select('workspace_member_id, contributor_targets(target_amount, target_currency, cycle_id)')
      .eq('container_id', cycle.container_id)
      .eq('money_enabled', true);

    // Send each participant their own target amount (not a shared
    // first-member amount).
    for (const p of (participants || [])) {
      const recipientTarget = (p.contributor_targets || []).find((t) => t.cycle_id === cycle.id);

      try {
        await notification.send({
          type:          'cycle_started',
          workspaceId:   container.workspace_id,
          recipientIds:  [p.workspace_member_id],
          referenceType: 'container',
          referenceId:   cycle.container_id,
          dedupKey:      `cycle_started:${cycle.id}`,
          variables: {
            container: container.name,
            amount:    recipientTarget ? `${recipientTarget.target_amount} ${recipientTarget.target_currency}` : 'TBD',
          },
        });
      } catch (err) {
        logger.error('Cycle lifecycle: failed to send cycle_started notification', { cycleId: cycle.id, memberId: p.workspace_member_id, error: err.message });
      }
    }
  }

  return (toOpen || []).length;
}

// Carry-forward is a DEBT, not a payment: it raises the participant's
// target for the next cycle by whatever they still owed on the closed
// one. It does NOT insert a ledger_entries row. Every summary/report in
// this app treats a PAID_STATUSES ledger entry (confirmed, or disputed-
// then-resolved — see constants/ledger-status.js) as money actually
// received (getLedgerSummary, dashboard/container/participant/invite
// previews), so a PAID_STATUSES carry_forward entry for the outstanding
// amount used to make an unpaid participant look like they'd already
// paid it in the new cycle. Raising contributor_targets.target_amount
// instead means their existing paid-vs-target comparison
// (participant.service.js#getCycleTargets) now naturally shows
// "partial"/"overdue" until they actually pay the larger amount — no
// other reporting code needed to change.
//
// This filter MUST match PAID_STATUSES exactly, not just 'confirmed':
// an entry that was confirmed, disputed, and then resolved in the
// contributor's favor is still money they actually paid. Filtering on
// 'confirmed' alone used to make this function treat that money as
// still outstanding and add it a second time as carry-forward debt on
// the next cycle — a real double-charge, not just a reporting gap.
//
// apply_cycle_carry_forward_atomic (migrations/001_schema.sql)
// does the supersede-and-insert atomically and is idempotent per
// (participant, closed cycle) via a unique constraint, so a lifecycle
// re-run can't double-apply the same debt.
async function carryForwardUnpaid(cycle) {
  const containerName = cycle.containers?.name || 'your pool'; // not the raw container id
  const { data: participants } = await supabaseAdmin
    .from('container_participants')
    .select('id, workspace_member_id, contributor_targets(target_amount, target_currency, cycle_id, is_current)')
    .eq('container_id', cycle.container_id)
    .eq('money_enabled', true);

  const { data: ledger } = await selectAll(() => supabaseAdmin
    .from('ledger_entries')
    .select('contributor_id, base_amount, status, cycle_id, entry_type')
    .eq('cycle_id', cycle.id)
    .in('status', PAID_STATUSES));

  const { data: nextCycle } = await supabaseAdmin
    .from('container_cycles')
    .select('id, cycle_end')
    .eq('container_id', cycle.container_id)
    .in('status', ['open', 'upcoming'])
    .neq('id', cycle.id)
    .order('cycle_number', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!nextCycle?.id) return;

  for (const p of (participants || [])) {
    const cycleTarget = (p.contributor_targets || []).find((t) => t.cycle_id === cycle.id && t.is_current);
    if (!cycleTarget) continue;

    // Exact (integer-cent) arithmetic: 0.70 + 0.10 as doubles is
    // 0.7999999999999999, which made a fully-paid member look underpaid.
    const paid        = sumCredits((ledger || []).filter((le) => le.contributor_id === p.workspace_member_id));
    const outstanding = subtractMoney(cycleTarget.target_amount, paid);
    if (outstanding <= 0) continue;

    try {
      const { data: result, error } = await supabaseAdmin.rpc('apply_cycle_carry_forward_atomic', {
        p_container_participant_id: p.id,
        p_container_id:             cycle.container_id,
        p_workspace_member_id:      p.workspace_member_id,
        p_from_cycle_id:            cycle.id,
        p_to_cycle_id:              nextCycle.id,
        p_amount:                   outstanding,
        p_currency:                 cycleTarget.target_currency,
        p_due_date:                 nextCycle.cycle_end,
        // System-applied, like cycle_generation.service.js's per-cycle
        // target rows — attributed to whoever created the container
        // rather than a nullable "system" actor.
        p_set_by:                   cycle.containers.created_by,
      });
      if (error) throw new Error(error.message);

      if (!result?.applied) continue; // already carried forward by a previous run

      await notification.send({
        type:          'carry_forward_applied',
        workspaceId:   cycle.containers.workspace_id,
        recipientIds:  [p.workspace_member_id],
        referenceType: 'container',
        referenceId:   cycle.container_id,
        dedupKey:      `carry_forward_applied:${cycle.id}:${p.workspace_member_id}`,
        variables: {
          amount:    `${outstanding.toFixed(2)} ${cycleTarget.target_currency}`,
          container: containerName,
        },
      });
    } catch (err) {
      logger.error('Cycle lifecycle: failed to carry forward unpaid balance', { cycleId: cycle.id, nextCycleId: nextCycle.id, memberId: p.workspace_member_id, error: err.message });
    }
  }
}

async function closeDueCycles(utcToday, now = new Date()) {
  const { data: candidates } = await supabaseAdmin
    .from('container_cycles')
    .select('*, containers!container_cycles_container_id_fkey!inner(workspace_id, name, carry_forward_unpaid, created_by, status, deleted_at, workspaces(timezone))')
    .eq('status', 'open')
    // EP-10: an inactive pool's cycles are never closed by the job, so no unpaid-balance
    // debt is created or announced for a pool the admin has completed, archived or deleted.
    .eq('containers.status', 'active')
    .is('containers.deleted_at', null)
    .lt('cycle_end', addDays(utcToday, 1));
  // A cycle is over once its last day has ended in the workspace's timezone.
  // Oldest first. After downtime several cycles of one pool can be due together; carry-forward
  // targets "the earliest open/upcoming cycle", so closing Oct before Sep would push Oct's
  // unpaid balance into the still-open Sep instead of Nov. The query returns no order.
  const toClose = (candidates || [])
    .filter((c) => c.cycle_end < todayInZone(tzOf(c), now))
    .sort((a, b) => (a.cycle_end < b.cycle_end ? -1 : a.cycle_end > b.cycle_end ? 1 : 0));

  let closed = 0;

  for (const cycle of (toClose || [])) {
    // Claim the cycle FIRST with a conditional update, so two overlapping runs can't
    // both process it and double-insert carry-forward entries.
    const { data: claimed, error: claimErr } = await supabaseAdmin
      .from('container_cycles')
      .update({ status: 'closed', closed_at: new Date().toISOString() })
      .eq('id', cycle.id)
      .eq('status', 'open')
      .select('id')
      .maybeSingle();

    if (claimErr) {
      logger.error('Cycle lifecycle: failed to claim cycle for closing', { cycleId: cycle.id, error: claimErr.message });
      continue;
    }
    if (!claimed) continue; // another run already closed it

    try {
      if (cycle.containers?.carry_forward_unpaid) await carryForwardUnpaid(cycle);

      await getQueue('cycle-generation-queue').add(
        'generate-cycles',
        { container_id: cycle.container_id, generate_months_ahead: 3 }
      );
      closed++;
    } catch (err) {
      // Compensate: reopen so the next run retries (carryForwardUnpaid is safe to repeat).
      await supabaseAdmin.from('container_cycles').update({ status: 'open', closed_at: null }).eq('id', cycle.id);
      logger.error('Cycle lifecycle: closing failed, cycle reopened for retry', { cycleId: cycle.id, error: err.message });
    }
  }

  return closed;
}

async function runCycleLifecycle() {
  const now      = new Date();
  const today    = now.toISOString().split('T')[0];
  logger.info('Running cycle lifecycle', { today });

  const opened = await openDueCycles(today, now);
  const closed = await closeDueCycles(today, now);

  logger.info('Cycle lifecycle complete', { opened, closed });
}

module.exports = { runCycleLifecycle };
