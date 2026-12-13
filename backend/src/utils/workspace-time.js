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

/** Calendar month arithmetic with the same overflow behaviour as Date#setUTCMonth. */
function addMonths(dateStr, months) {
  const d = toDate(dateStr);
  d.setUTCMonth(d.getUTCMonth() + months);
  return fromDate(d);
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

module.exports = { DEFAULT_TIMEZONE, isValidTimeZone, todayInZone, addDays, addMonths, addYears, getWorkspaceTimezone };
