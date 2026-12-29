// src/utils/workspace-time.js
//
// "What day is it?" depends on where the workspace is. A recurring cycle runs
// from one calendar date to another, so the day boundary must be the
// workspace's local midnight, not the server's UTC midnight.
//
// All date strings here are 'YYYY-MM-DD'. Calendar arithmetic is done in UTC on
// those strings so it can never be shifted by the server's own timezone or DST.

const DEFAULT_TIMEZONE = 'UTC';

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The local calendar date ('YYYY-MM-DD') in `timezone` at instant `now`. */
function todayInZone(timezone, now = new Date()) {
  const tz = isValidTimeZone(timezone) ? timezone : DEFAULT_TIMEZONE;
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function toDate(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`);
}

function fromDate(d) {
  return d.toISOString().slice(0, 10);
}

function addDays(dateStr, days) {
  const d = toDate(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return fromDate(d);
}

/** Whole calendar days from `fromStr` to `toStr`; negative when `toStr` is earlier. */
function daysBetween(fromStr, toStr) {
  return Math.round((toDate(toStr) - toDate(fromStr)) / 86400000);
}

/** Calendar month arithmetic with the same overflow behaviour as Date#setUTCMonth. */
function addMonths(dateStr, months) {
  const d = toDate(dateStr);
  d.setUTCMonth(d.getUTCMonth() + months);
  return fromDate(d);
}

/**
 * Calendar months that keep an ANCHOR day-of-month and clamp to the end of short
 * months (Jan 31 + 1 month -> Feb 28/29, then + 1 more -> Mar 31), instead of
 * overflowing into the next month like addMonths does (EP-23). Chaining cycle
 * boundaries with plain addMonths drifted a monthly pool started on the 31st to
 * the 3rd, then the 3rd forever.
 */
function addMonthsAnchored(dateStr, months, anchorDay) {
  const d = toDate(dateStr);
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromDate(new Date(Date.UTC(year, month, Math.min(anchorDay || d.getUTCDate(), lastDay))));
}

function addYears(dateStr, years) {
  const d = toDate(dateStr);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return fromDate(d);
}

/** Timezone of a workspace; any lookup problem falls back to UTC (the old behaviour). */
async function getWorkspaceTimezone(workspaceId) {
  const { supabaseAdmin } = require('../config/supabase');
  const { data } = await supabaseAdmin
    .from('workspaces')
    .select('timezone')
    .eq('id', workspaceId)
    .maybeSingle();
  return isValidTimeZone(data?.timezone) ? data.timezone : DEFAULT_TIMEZONE;
}

module.exports = { DEFAULT_TIMEZONE, isValidTimeZone, todayInZone, addDays, daysBetween, addMonths, addMonthsAnchored, addYears, getWorkspaceTimezone };
