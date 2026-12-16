// src/services/cycle_totals.service.js
//
// container_cycles.total_expected / total_collected are columns that nothing in the
// backend ever writes (they stay NULL / 0.00 forever), but the Cycles tab and the
// dashboard pool card render them, so every cycle looked like "0 collected of 0".
// This derives both figures at read time from the sources of truth instead:
//   expected  = sum of the cycle's current per-member targets (contributor_targets)
//   collected = money paid in against the cycle (PAID_STATUSES ledger rows, credits only)
// No schema change, nothing is written, and stored values are only ever overridden.

const { supabaseAdmin } = require('../config/supabase');
const { PAID_STATUSES } = require('../constants/ledger-status');
const { sumMoney } = require('../utils/money');
const { sumCredits } = require('../utils/ledger-math');

async function withCycleTotals(cycles) {
  const list = (cycles || []).filter(Boolean);
  if (!list.length) return cycles;
  const ids = list.map((c) => c.id);

  const [{ data: targets, error: tErr }, { data: entries, error: eErr }] = await Promise.all([
    supabaseAdmin.from('contributor_targets').select('cycle_id, target_amount').in('cycle_id', ids).eq('is_current', true),
    supabaseAdmin.from('ledger_entries').select('cycle_id, base_amount, entry_type').in('cycle_id', ids).in('status', PAID_STATUSES),
  ]);
  // Fail soft: keep the stored values rather than breaking the whole page.
  if (tErr || eErr) return cycles;

  const byCycle = new Map(ids.map((id) => [id, { targets: [], entries: [] }]));
  for (const t of targets || []) byCycle.get(t.cycle_id)?.targets.push(t.target_amount);
  for (const e of entries || []) byCycle.get(e.cycle_id)?.entries.push(e);

  const totals = new Map(ids.map((id) => {
    const g = byCycle.get(id);
    return [id, { total_expected: sumMoney(g.targets), total_collected: sumCredits(g.entries) }];
  }));
  return cycles.map((c) => (c && totals.has(c.id) ? { ...c, ...totals.get(c.id) } : c));
}

module.exports = { withCycleTotals };
