const { supabaseAdmin } = require('../config/supabase');
const { AppError } = require('../utils/errors');
const { PAID_STATUSES, PENDING_STATUSES } = require('../constants/ledger-status');

// Same entry kinds the app counts as money in: contributions and the additive corrections admins
// record against them. Expenses and carry-forward balances are not contributions.
const REPORT_ENTRY_TYPES = Object.freeze(['contribution', 'correction']);
const PAGE_SIZE = 1000;
const MAX_ROWS = 20000;

const unavailable = () => new AppError('The contribution report is unavailable. Please try again.', 503, 'CONTRIBUTION_REPORT_UNAVAILABLE');
const tooLarge = () => new AppError('That period holds too many entries to total at once. Ask for a shorter period or one container.', 422, 'CONTRIBUTION_REPORT_TOO_LARGE');

/** "1234.50" to integer cents, so sums are exact. Anything that is not a plain amount fails closed. */
function toCents(value) {
  const text = typeof value === 'number' ? value.toFixed(2) : String(value ?? '');
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) throw unavailable();
  const cents = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0') || 0);
  if (!Number.isSafeInteger(cents)) throw unavailable();
  return match[1] === '-' ? -cents : cents;
}
const fromCents = (cents) => `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;

function bucketFor(status) {
  if (PAID_STATUSES.includes(status)) return 'confirmed';
  if (PENDING_STATUSES.includes(status)) return 'pending';
  if (status === 'disputed') return 'disputed';
  return null; // reversed entries are not money anyone holds
}

/**
 * Server-computed contribution totals over a period, by status and by original currency.
 * Dates are UTC: the workspace has no time zone of its own. `to` is an exclusive upper bound.
 * Callers decide whose entries may be read: a null contributorId means everyone's.
 */
async function getContributionReport({ workspaceId, containerId = null, contributorId = null, fromIso = null, toExclusiveIso = null }) {
  const rows = [];
  for (let offset = 0; offset < MAX_ROWS + PAGE_SIZE; offset += PAGE_SIZE) {
    let query = supabaseAdmin
      .from('ledger_entries')
      .select('id, status, base_amount, original_amount, original_currency')
      .eq('workspace_id', workspaceId)
      .in('entry_type', REPORT_ENTRY_TYPES);
    if (containerId) query = query.eq('container_id', containerId);
    if (contributorId) query = query.eq('contributor_id', contributorId);
    if (fromIso) query = query.gte('recorded_at', fromIso);
    if (toExclusiveIso) query = query.lt('recorded_at', toExclusiveIso);
    const { data, error } = await query.order('id', { ascending: true }).range(offset, offset + PAGE_SIZE - 1);
    if (error || !Array.isArray(data)) throw unavailable();
    rows.push(...data);
    if (rows.length > MAX_ROWS) throw tooLarge();
    if (data.length < PAGE_SIZE) break;
  }

  const totals = { confirmed: { count: 0, cents: 0 }, pending: { count: 0, cents: 0 }, disputed: { count: 0, cents: 0 } };
  const currencies = new Map();
  for (const row of rows) {
    const bucket = bucketFor(row.status);
    if (!bucket) continue;
    totals[bucket].count += 1;
    totals[bucket].cents += toCents(row.base_amount);
    const code = String(row.original_currency);
    const entry = currencies.get(code) ?? { confirmed: 0, pending: 0, disputed: 0 };
    entry[bucket] += toCents(row.original_amount);
    currencies.set(code, entry);
  }

  const shape = ({ count, cents }) => ({ count, base_total: fromCents(cents) });
  return {
    totals: { confirmed: shape(totals.confirmed), pending: shape(totals.pending), disputed: shape(totals.disputed) },
    // Original amounts per currency, never converted into one another.
    by_original_currency: [...currencies.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, sums]) => ({
      currency, confirmed_total: fromCents(sums.confirmed), pending_total: fromCents(sums.pending), disputed_total: fromCents(sums.disputed),
    })),
  };
}

module.exports = { getContributionReport, REPORT_ENTRY_TYPES, MAX_ROWS };
