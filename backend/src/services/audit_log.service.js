// src/services/audit_log.service.js
//
// Named audit_log.service.js (not audit.service.js) because
// services/audit.service.js already exists — it's the fire-and-forget
// audit.log()/fromReq() writer used by every other controller. This file
// is a distinct concern: the paginated audit-log *read* view, its CSV
// export, and the two lookups that feed the page's filters.
//
// The shared applyAuditLogFilters() helper keeps the paginated view and
// the CSV export from drifting out of sync.

const { supabaseAdmin } = require('../config/supabase');
const { describeAuditDetails, listAuditActions, MEMBER_VISIBLE_ACTIONS } = require('../constants/audit-actions');
const { AUDIT_EXPORT_MAX_ROWS, AUDIT_EXPORT_BATCH_SIZE } = require('../constants/audit-limits');
const { csvSafe } = require('../utils/csv-safe');
const { selectAll } = require('../utils/select-all');

const { getMemberAvatars } = require('./avatar.service');

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

// PostgREST answers 416 / PGRST103 when the requested offset is past the last row.
const PGRST_RANGE_NOT_SATISFIABLE = 'PGRST103';

/** Keeps the database error code, so the error handler can tell bad input (400) from a real failure. */
function dbError(error) {
  const err = new Error(error.message);
  if (error.code) err.code = error.code;
  return err;
}

function startOfDayUtc(date) {
  return `${date}T00:00:00.000Z`;
}

function startOfNextDayUtc(date) {
  const next = new Date(startOfDayUtc(date));
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}

/**
 * `from` / `to` are either a calendar day (YYYY-MM-DD, read as a UTC day) or a full
 * instant. A day-only `to` must include the whole day, so it becomes "before the start
 * of the next day"; comparing against midnight dropped every entry after 00:00 (ACT-01).
 * An instant `to` is inclusive.
 */
function applyAuditLogFilters(query, { action, actor_member_id, from, to } = {}) {
  if (action)          query = query.eq('action', action);
  if (actor_member_id) query = query.eq('actor_member_id', actor_member_id);
  if (from)            query = query.gte('created_at', DATE_ONLY_RE.test(from) ? startOfDayUtc(from) : from);
  if (to) {
    query = DATE_ONLY_RE.test(to)
      ? query.lt('created_at', startOfNextDayUtc(to))
      : query.lte('created_at', to);
  }
  return query;
}

// Newest first, with the id as a tiebreaker so rows that share a timestamp keep a
// stable position from one page (or batch) to the next (SE-2).
function orderNewestFirst(query) {
  return query.order('created_at', { ascending: false }).order('id', { ascending: false });
}

// Members see names only: never amounts, who paid, or who an announcement went to.
const MEMBER_DETAIL_KEYS = ['name', 'title', 'container_name', 'source_container_name'];
const memberMetadata = (metadata) =>
  Object.fromEntries(Object.entries(metadata || {}).filter(([key]) => MEMBER_DETAIL_KEYS.includes(key)));

/** Number of rows in the workspace's log that match the filters. */
async function countAuditLog({ workspaceId, filters, memberView }) {
  let query = supabaseAdmin
    .from('audit_log')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId);

  if (memberView) query = query.in('action', MEMBER_VISIBLE_ACTIONS);
  query = applyAuditLogFilters(query, filters);

  const { count, error } = await query;
  if (error) throw dbError(error);
  return count || 0;
}

/**
 * Paginated audit log for a workspace, with actor display names resolved and
 * metadata rendered as readable `details` (no raw ids, IPs or user agents).
 * A page past the last one is an empty page with the real total, not an error (ACT-08).
 * @returns {Promise<{entries: Array, count: number, page: number, perPage: number}>}
 */
async function getAuditLog({ workspaceId, filters: requested, page, perPage, offset, memberView }) {
  // Filtering by person stays admin-only.
  const filters = memberView ? { ...requested, actor_member_id: undefined } : requested;

  let query = supabaseAdmin
    .from('audit_log')
    .select('id, action, target_type, metadata, created_at, actor_member_id, actor_member:workspace_members!actor_member_id(display_name)', { count: 'exact' })
    .eq('workspace_id', workspaceId);

  if (memberView) query = query.in('action', MEMBER_VISIBLE_ACTIONS);
  query = orderNewestFirst(applyAuditLogFilters(query, filters)).range(offset, offset + perPage - 1);

  const { data, error, count } = await query;

  if (error) {
    if (error.code === PGRST_RANGE_NOT_SATISFIABLE) {
      return { entries: [], count: await countAuditLog({ workspaceId, filters, memberView }), page, perPage };
    }
    throw dbError(error);
  }

  const avatars = await getMemberAvatars(workspaceId, (data || []).map((e) => e.actor_member_id));

  // Explicit allowlist of response fields. The row also holds ip_address,
  // user_agent, actor ids and raw target ids; none of those belong in the
  // Activities page payload, and metadata is turned into readable details
  // instead of being sent as raw JSON.
  const entries = (data || []).map((e) => ({
    id:          e.id,
    action:      e.action,
    target_type: e.target_type,
    actor_name:  e.actor_member?.display_name || 'System',
    actor_avatar_url: avatars.get(e.actor_member_id) || null,
    details:     describeAuditDetails(memberView ? memberMetadata(e.metadata) : e.metadata),
    created_at:  e.created_at,
  }));

  return { entries, count: count || 0, page, perPage };
}

const EXPORT_COLUMNS = 'id, action, target_type, target_id, metadata, created_at, actor_member:workspace_members!actor_member_id(display_name)';

// Next batch strictly after `cursor` in (created_at desc, id desc) order. A cursor is
// used instead of an offset so rows written while the export is running cannot shift
// the batches and repeat or skip an entry.
async function fetchExportBatch({ workspaceId, filters, cursor, size }) {
  let query = supabaseAdmin.from('audit_log').select(EXPORT_COLUMNS).eq('workspace_id', workspaceId);
  query = orderNewestFirst(applyAuditLogFilters(query, filters)).limit(size);

  if (cursor) {
    query = query.or(`created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`);
  }

  const { data, error } = await query;
  if (error) throw dbError(error);
  return data || [];
}

// One CSV cell: text that a spreadsheet would read as a formula is neutralised
// first (ACT-02), then the cell is quoted with embedded quotes doubled.
function csvCell(value) {
  const text = csvSafe(String(value ?? ''));
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * The newest `max` matching rows. Reads until a batch comes back empty rather than
 * counting first: a count taken up front goes stale as soon as someone does something,
 * and entries written after it would push the oldest ones out of the file unnoticed.
 * (A merely short batch is not the end either — the server may cap rows per response
 * below our batch size.)
 */
async function readNewestRows({ workspaceId, filters, max }) {
  const rows = [];
  let cursor = null;
  while (rows.length < max) {
    const batch = await fetchExportBatch({
      workspaceId, filters, cursor,
      size: Math.min(AUDIT_EXPORT_BATCH_SIZE, max - rows.length),
    });
    if (!batch.length) return { rows, truncated: false };
    rows.push(...batch);
    const last = batch[batch.length - 1];
    cursor = { created_at: last.created_at, id: last.id };
  }
  // Stopped at the ceiling: is there anything older left?
  const older = await fetchExportBatch({ workspaceId, filters, cursor, size: 1 });
  return { rows, truncated: older.length > 0 };
}

/**
 * CSV export of the audit log for a workspace, same filters as getAuditLog, newest
 * first. Pages through the log (up to `limit`, never more than AUDIT_EXPORT_MAX_ROWS)
 * and, when that is not everything, reports how many rows matched so the caller can
 * tell the person the file is not the whole log (ACT-04).
 * @returns {Promise<{csv: string, total: number, exported: number, truncated: boolean}>}
 */
async function exportAuditLogCsv({ workspaceId, filters, limit = AUDIT_EXPORT_MAX_ROWS }) {
  const { rows, truncated } = await readNewestRows({ workspaceId, filters, max: Math.min(limit, AUDIT_EXPORT_MAX_ROWS) });
  const total = truncated ? await countAuditLog({ workspaceId, filters }) : rows.length;

  const headers = ['Date', 'Action', 'Actor', 'Target Type', 'Target ID', 'Metadata'];
  const lines = rows.map((entry) => [
    entry.created_at,
    entry.action,
    entry.actor_member?.display_name || 'System',
    entry.target_type || '',
    entry.target_id   || '',
    JSON.stringify(entry.metadata || {}),
  ].map(csvCell).join(','));

  return {
    csv:       [headers.join(','), ...lines].join('\n'),
    total,
    exported:  rows.length,
    truncated,
  };
}

/** Every action the log can contain, for the Action filter (ACT-09). */
function getAuditActions({ memberView } = {}) {
  const actions = listAuditActions();
  return memberView ? actions.filter((a) => MEMBER_VISIBLE_ACTIONS.includes(a.value)) : actions;
}

/**
 * People who can appear as an actor in this workspace's log, removed members
 * included, so "what did the person we removed do?" can be asked (ACT-10). A member
 * with log entries can never be hard-deleted (foreign key), so soft-deleted rows
 * cover every former actor.
 * @returns {Promise<{id: string, display_name: string, removed: boolean}[]>}
 */
async function getAuditActors({ workspaceId }) {
  const { data, error } = await selectAll(() =>
    supabaseAdmin.from('workspace_members').select('id, display_name, deleted_at').eq('workspace_id', workspaceId));
  if (error) throw dbError(error);

  return data
    .map((m) => ({ id: m.id, display_name: m.display_name, removed: !!m.deleted_at }))
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
}

module.exports = {
  getAuditLog,
  exportAuditLogCsv,
  getAuditActions,
  getAuditActors,
  applyAuditLogFilters,
};
