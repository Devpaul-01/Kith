// src/services/reminder.service.js
const { supabaseAdmin } = require('../config/supabase');
const notification      = require('./notification.service');
const logger            = require('../utils/logger');
const { PAID_STATUSES } = require('../constants/ledger-status');
const { subtractMoney } = require('../utils/money');
const { sumCredits } = require('../utils/ledger-math');
const { todayInZone, addDays } = require('../utils/workspace-time');

// Due dates and cycle ends are calendar dates in the WORKSPACE's timezone. Each
// query below fetches a day more than needed on either side (no timezone is more
// than a day away from UTC), then each row is compared with its own local today.
const localToday = (container, now) => todayInZone(container?.workspaces?.timezone, now);

async function sendUpcomingPaymentReminders(utcToday, now) {
  const { data: upcomingTargets } = await supabaseAdmin
    .from('contributor_targets')
    .select(`
      id, target_amount, target_currency, due_date,
      workspace_member_id,
      container:containers!container_id(id, name, workspace_id, status, workspaces(timezone)),
      cycle_id
    `)
    .eq('is_current', true)
    .gte('due_date', addDays(utcToday, -1))
    .lte('due_date', addDays(utcToday, 8))
    .is('cycle_id', null);

  for (const target of (upcomingTargets || [])) {
    if (!target.container || target.container.status !== 'active') continue;

    const today = localToday(target.container, now);
    if (target.due_date < today || target.due_date > addDays(today, 7)) continue;

    try {
      await notification.send({
        type:          'payment_reminder',
        workspaceId:   target.container.workspace_id,
        recipientIds:  [target.workspace_member_id],
        referenceType: 'container',
        referenceId:   target.container.id,
        variables: {
          amount:    `${target.target_amount} ${target.target_currency}`,
          container: target.container.name,
          due_date:  target.due_date,
        },
        dedupKey: `payment_reminder:${target.id}:${today}`,
      });
    } catch (err) {
      // Isolate per-item failures so one bad target doesn't fail the
      // entire scan (and force BullMQ to retry — and re-send — every
      // reminder in the batch).
      logger.error('Reminder scan: failed to send payment_reminder', { targetId: target.id, error: err.message });
    }
  }
}

async function sendOverdueReminders(utcToday, now) {
  const { data: overdueTargets } = await supabaseAdmin
    .from('contributor_targets')
    .select(`
      id, target_amount, target_currency, due_date,
      workspace_member_id,
      container:containers!container_id(id, name, workspace_id, status, workspaces(timezone))
    `)
    .eq('is_current', true)
    .lt('due_date', addDays(utcToday, 1))
    .is('cycle_id', null);

  const overdue = (overdueTargets || []).filter(
    (t) => t.container && t.due_date < localToday(t.container, now),
  );

  for (const target of overdue) {
    if (target.container.status !== 'active') continue;

    try {
      await notification.send({
        type:          'overdue_reminder',
        workspaceId:   target.container.workspace_id,
        recipientIds:  [target.workspace_member_id],
        referenceType: 'container',
        referenceId:   target.container.id,
        variables:     { container: target.container.name },
        dedupKey:      `overdue_reminder:${target.id}:${localToday(target.container, now)}`,
      });
    } catch (err) {
      logger.error('Reminder scan: failed to send overdue_reminder', { targetId: target.id, error: err.message });
    }
  }

  return overdue;
}

// Reuses the overdueTargets already fetched by sendOverdueReminders (no
// extra query), grouped by container, one summary per container per day
// to that container's workspace admins.
async function sendAdminOverdueSummaries(overdueTargets, now) {
  const overdueByContainer = new Map();
  for (const target of overdueTargets) {
    if (!target.container || target.container.status !== 'active') continue;
    const key = target.container.id;
    if (!overdueByContainer.has(key)) {
      overdueByContainer.set(key, { container: target.container, count: 0 });
    }
    overdueByContainer.get(key).count += 1;
  }

  for (const { container, count } of overdueByContainer.values()) {
    try {
      const { data: admins } = await supabaseAdmin
        .from('workspace_members')
        .select('id')
        .eq('workspace_id', container.workspace_id)
        .eq('role', 'admin')
        .eq('is_active', true)
        .is('deleted_at', null);

      await notification.send({
        type:          'overdue_summary_admin',
        workspaceId:   container.workspace_id,
        recipientIds:  (admins || []).map((a) => a.id),
        referenceType: 'container',
        referenceId:   container.id,
        variables:     { count, container: container.name },
        dedupKey:      `overdue_summary_admin:${container.id}:${localToday(container, now)}`,
      });
    } catch (err) {
      logger.error('Reminder scan: failed to send overdue_summary_admin', { containerId: container.id, error: err.message });
    }
  }
}

// Notifies participants of open recurring-pool cycles ending within the
// next 3 days who still have an outstanding balance for that cycle.
async function sendCycleClosingSoonReminders(utcToday, now) {
  const { data: closingSoonCycles } = await supabaseAdmin
    .from('container_cycles')
    .select('id, cycle_end, container_id, containers!container_cycles_container_id_fkey(id, name, workspace_id, status, workspaces(timezone))')
    .eq('status', 'open')
    .gte('cycle_end', addDays(utcToday, -1))
    .lte('cycle_end', addDays(utcToday, 4));

  for (const cycle of (closingSoonCycles || [])) {
    if (!cycle.containers || cycle.containers.status !== 'active') continue;

    const today = localToday(cycle.containers, now);
    if (cycle.cycle_end < today || cycle.cycle_end > addDays(today, 3)) continue;

    try {
      const [{ data: participants }, { data: cycleLedger }] = await Promise.all([
        supabaseAdmin
          .from('container_participants')
          .select('workspace_member_id, contributor_targets(target_amount, target_currency, cycle_id, is_current)')
          .eq('container_id', cycle.container_id)
          .eq('money_enabled', true),
        // PAID_STATUSES (not just 'confirmed') — a resolved dispute is
        // still money the participant paid, and should not trigger a
        // "you still owe" reminder for an amount they've already settled.
        supabaseAdmin
          .from('ledger_entries')
          .select('contributor_id, base_amount, entry_type')
          .eq('cycle_id', cycle.id)
          .in('status', PAID_STATUSES),
      ]);

      for (const p of (participants || [])) {
        const cycleTarget = (p.contributor_targets || []).find((t) => t.cycle_id === cycle.id && t.is_current);
        if (!cycleTarget) continue;

        // Exact cents: 0.70 + 0.10 as doubles is 0.7999999999999999, which
        // used to tell a fully-paid member they still had money remaining.
        const paid = sumCredits(
          (cycleLedger || []).filter((le) => le.contributor_id === p.workspace_member_id),
        );
        const outstanding = subtractMoney(cycleTarget.target_amount, paid);
        if (outstanding <= 0) continue;

        await notification.send({
          type:          'cycle_closing_soon',
          workspaceId:   cycle.containers.workspace_id,
          recipientIds:  [p.workspace_member_id],
          referenceType: 'container',
          referenceId:   cycle.container_id,
          variables: {
            container:   cycle.containers.name,
            due_date:    cycle.cycle_end,
            outstanding: `${outstanding.toFixed(2)} ${cycleTarget.target_currency}`,
          },
          dedupKey: `cycle_closing_soon:${cycle.id}:${p.workspace_member_id}:${today}`,
        });
      }
    } catch (err) {
      logger.error('Reminder scan: failed to send cycle_closing_soon', { cycleId: cycle.id, error: err.message });
    }
  }
}

async function runReminderScan() {
  const now = new Date();
  const utcToday = now.toISOString().split('T')[0];
  logger.info('Running reminder scan', { utcToday });

  await sendUpcomingPaymentReminders(utcToday, now);

  const overdueTargets = await sendOverdueReminders(utcToday, now);
  await sendAdminOverdueSummaries(overdueTargets, now);

  await sendCycleClosingSoonReminders(utcToday, now);

  logger.info('Reminder scan complete', { utcToday });
}

module.exports = { runReminderScan };
