// src/services/cycle_generation.service.js
//
// Preserves the batch-fetch optimization (all pool_cycle_overrides +
// participants fetched once upfront into lookup Maps, eliminating
// O(participants × cycles) DB round trips inside the loop).

const { supabaseAdmin } = require('../config/supabase');
const logger = require('../utils/logger');
const { todayInZone, addDays, addMonths, addMonthsAnchored, getWorkspaceTimezone } = require('../utils/workspace-time');

// EP-05/06: member-level overrides for one (cycle_start, member). The LATEST one wins
// (an "adjust" after a "skip" un-skips; a second "adjust" replaces the first), matching
// resync_cycle_target() in migrations/001_schema.sql. Ties keep insertion order.
function latestMemberOverrides(overrides) {
  const latest = new Map();
  (overrides || [])
    .filter((o) => o.override_type === 'skip_member' || o.override_type === 'adjust_target')
    .map((o, i) => ({ o, i, t: o.created_at ? new Date(o.created_at).getTime() : 0 }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .forEach(({ o }) => latest.set(`${o.cycle_start}:${o.member_id}`, o));
  return latest;
}

// EP-22: one run never writes more than this many cycles (about 10 years of weekly
// cycles), so a pool with a far-past start cannot hold a worker for minutes. Whatever
// is left is picked up by the next run (the daily maintenance job continues from the
// last stored cycle).
const MAX_CYCLES_PER_RUN = 520;

async function generateCycles({ container_id, generate_months_ahead = 3 }) {
  logger.info('Generating cycles', { container_id, generate_months_ahead });

  const { data: container } = await supabaseAdmin
    .from('containers')
    .select('*')
    .eq('id', container_id)
    .eq('container_type', 'recurring')
    .eq('status', 'active')
    .is('deleted_at', null)
    .maybeSingle();

  if (!container) return;

  const { data: lastCycle } = await supabaseAdmin
    .from('container_cycles')
    .select('*')
    .eq('container_id', container_id)
    .order('cycle_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  let nextCycleNumber = 1;
  // Calendar dates as 'YYYY-MM-DD' strings, advanced with UTC calendar math so the
  // server's own timezone/DST can never shift a cycle boundary.
  let nextStart       = String(container.recurrence_start).slice(0, 10);

  if (lastCycle) {
    nextCycleNumber = lastCycle.cycle_number + 1;
    nextStart       = addDays(String(lastCycle.cycle_end).slice(0, 10), 1);
  }

  // "Today" is the workspace's local date: a cycle opens at the workspace's
  // midnight, not at UTC midnight.
  const timezone = await getWorkspaceTimezone(container.workspace_id);
  const today    = todayInZone(timezone);

  let cutoffDate = addMonths(today, generate_months_ahead);
  if (container.recurrence_end) {
    const end = String(container.recurrence_end).slice(0, 10);
    if (end < cutoffDate) cutoffDate = end;
  }

  const { data: allOverrides } = await supabaseAdmin
    .from('pool_cycle_overrides')
    .select('override_type, cycle_start, member_id, new_target, new_currency, created_at')
    .eq('container_id', container_id);

  const pauseOverrides  = new Set(
    (allOverrides || []).filter((o) => o.override_type === 'pause_pool').map((o) => o.cycle_start)
  );
  const memberOverrides = latestMemberOverrides(allOverrides);
  const skipOverrides   = new Set(
    [...memberOverrides].filter(([, o]) => o.override_type === 'skip_member').map(([k]) => k)
  );
  const adjustOverrides = new Map(
    [...memberOverrides]
      .filter(([, o]) => o.override_type === 'adjust_target')
      .map(([k, o]) => [k, { new_target: o.new_target, new_currency: o.new_currency }])
  );

  const { data: participants } = await supabaseAdmin
    .from('container_participants')
    .select('id, workspace_member_id, contributor_targets(target_amount, target_currency, is_current, cycle_id)')
    .eq('container_id', container_id)
    .eq('money_enabled', true);

  // Month-based cadences keep the day-of-month of the pool's start date (EP-23).
  const anchorDay = Number(String(container.recurrence_start).slice(8, 10)) || undefined;
  let generated = 0;

  while (nextStart <= cutoffDate) {
    if (generated >= MAX_CYCLES_PER_RUN) {
      logger.warn('Cycle generation hit the per-run cap; the rest continues on the next run', { container_id, cap: MAX_CYCLES_PER_RUN });
      break;
    }
    generated++;
    let cycleEnd;

    switch (container.recurrence_cadence) {
      case 'weekly':    cycleEnd = addDays(nextStart, 6); break;
      case 'monthly':   cycleEnd = addDays(addMonthsAnchored(nextStart, 1, anchorDay), -1); break;
      case 'quarterly': cycleEnd = addDays(addMonthsAnchored(nextStart, 3, anchorDay), -1); break;
      case 'yearly':    cycleEnd = addDays(addMonthsAnchored(nextStart, 12, anchorDay), -1); break;
      case 'custom':    cycleEnd = addDays(nextStart, (container.recurrence_days || 30) - 1); break;
      default:          cycleEnd = addDays(addMonthsAnchored(nextStart, 1, anchorDay), -1);
    }

    const cycleStartStr = nextStart;
    const cycleEndStr   = cycleEnd;

    const status = pauseOverrides.has(cycleStartStr)
      ? 'skipped'
      : (nextStart <= today ? 'open' : 'upcoming');

    const { data: cycleRow } = await supabaseAdmin
      .from('container_cycles')
      .upsert(
        { container_id, cycle_number: nextCycleNumber, cycle_start: cycleStartStr, cycle_end: cycleEndStr, status },
        { onConflict: 'container_id,cycle_start', ignoreDuplicates: true }
      )
      .select('id')
      .maybeSingle();

    if (cycleRow && status !== 'skipped') {
      const cycleId = cycleRow.id;

      for (const p of (participants || [])) {
        if (skipOverrides.has(`${cycleStartStr}:${p.workspace_member_id}`)) continue;

        const adjustOverride = adjustOverrides.get(`${cycleStartStr}:${p.workspace_member_id}`);
        const baseTarget     = (p.contributor_targets || []).find((t) => t.is_current && t.cycle_id === null);
        const targetAmount   = adjustOverride?.new_target   || baseTarget?.target_amount;
        const targetCurrency = adjustOverride?.new_currency || baseTarget?.target_currency;

        if (targetAmount) {
          await supabaseAdmin.from('contributor_targets').upsert(
            {
              container_participant_id: p.id,
              container_id,
              workspace_member_id: p.workspace_member_id,
              cycle_id:        cycleId,
              target_amount:   targetAmount,
              target_currency: targetCurrency,
              due_date:        cycleEndStr,
              set_by:          container.created_by,
              is_current:      true,
            },
            { ignoreDuplicates: true }
          );
        }
      }
    }

    nextCycleNumber++;
    nextStart = addDays(cycleEnd, 1);
  }

  await ensureCycleTargets(container_id);

  logger.info('Cycle generation complete', { container_id });
}

/**
 * Give every money-enabled participant a target in every open/upcoming cycle
 * that lacks one. Targets used to be written only at the moment a cycle row was
 * created, so a participant added to a recurring pool afterwards (or copied in
 * by "Convert to recurring") had no per-cycle target: every cycle showed
 * "skipped" for them and they could never be marked paid (BUG-008).
 * Safe to run repeatedly: the unique index on (participant, cycle) for current
 * targets turns re-inserts into no-ops. Overrides are honoured.
 */
async function ensureCycleTargets(containerId) {
  const { data: container } = await supabaseAdmin
    .from('containers').select('id, created_by')
    .eq('id', containerId)
    // EP-10: never (re)create targets for an inactive pool.
    .eq('status', 'active')
    .is('deleted_at', null)
    .maybeSingle();
  if (!container) return;

  const { data: cycles } = await supabaseAdmin
    .from('container_cycles')
    .select('id, cycle_start, cycle_end')
    .eq('container_id', containerId)
    .in('status', ['open', 'upcoming']);
  if (!cycles?.length) return;

  const { data: participants } = await supabaseAdmin
    .from('container_participants')
    .select('id, workspace_member_id, contributor_targets(target_amount, target_currency, is_current, cycle_id)')
    .eq('container_id', containerId)
    .eq('money_enabled', true);

  const { data: overrides } = await supabaseAdmin
    .from('pool_cycle_overrides')
    .select('cycle_start, member_id, override_type, new_target, new_currency, created_at')
    .eq('container_id', containerId);
  const memberOverrides = latestMemberOverrides(overrides);
  const skip   = new Set([...memberOverrides].filter(([, o]) => o.override_type === 'skip_member').map(([k]) => k));
  const adjust = new Map([...memberOverrides].filter(([, o]) => o.override_type === 'adjust_target'));

  for (const p of (participants || [])) {
    const base = (p.contributor_targets || []).find((t) => t.is_current && t.cycle_id === null);
    const have = new Set((p.contributor_targets || []).filter((t) => t.is_current && t.cycle_id).map((t) => t.cycle_id));

    for (const c of cycles) {
      if (have.has(c.id)) continue;
      const key = `${c.cycle_start}:${p.workspace_member_id}`;
      if (skip.has(key)) continue;
      const adj    = adjust.get(key);
      const amount = adj?.new_target || base?.target_amount;
      if (!amount) continue;

      await supabaseAdmin.from('contributor_targets').upsert({
        container_participant_id: p.id,
        container_id:             containerId,
        workspace_member_id:      p.workspace_member_id,
        cycle_id:                 c.id,
        target_amount:            amount,
        target_currency:          adj?.new_currency || base?.target_currency,
        due_date:                 c.cycle_end,
        set_by:                   container.created_by,
        is_current:               true,
      }, { ignoreDuplicates: true });
    }
  }
}

module.exports = { generateCycles, ensureCycleTargets, latestMemberOverrides };
