// src/constants/audit-limits.js
//
// Shared by the audit-log query validator and the export service so the two
// can never disagree about the ceiling.

// Most rows one audit-log export may return. The export pages through the table,
// so this bounds memory rather than working around a PostgREST row limit.
const AUDIT_EXPORT_MAX_ROWS = 50000;

// Rows fetched per round trip. Hosted Supabase caps a response at 1000 rows
// (db-max-rows), so a bigger page would be silently truncated.
const AUDIT_EXPORT_BATCH_SIZE = 1000;

module.exports = { AUDIT_EXPORT_MAX_ROWS, AUDIT_EXPORT_BATCH_SIZE };
