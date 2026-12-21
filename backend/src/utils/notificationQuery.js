// src/utils/notificationQuery.js
//
// Strict parsing for notification query/body parameters. Express hands us
// strings (or arrays/objects for repeated or bracketed params); coercing
// those silently turned `?is_read=banana` into "unread only" (audit F-08).
// Anything that is not an accepted value is a 400, never a guess.

const { ValidationError } = require('./errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INT_RE = /^[1-9][0-9]{0,8}$/;

/**
 * `is_read` filter. Accepts exactly "true" or "false" (case-insensitive,
 * surrounding whitespace ignored). Absent -> undefined (no filter).
 * Empty string, repeated params, numbers like "1"/"0", words like
 * "yes"/"banana" and non-string values are rejected.
 */
function parseIsRead(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ValidationError('is_read must be "true" or "false"', 'is_read');
  }
  const v = value.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new ValidationError('is_read must be "true" or "false"', 'is_read');
}

/**
 * Optional workspace id. Absent/blank-ish placeholders that older clients
 * send for "no workspace" ("undefined", "null") are treated as absent, as
 * resolveMember always did. Anything else must be a UUID.
 */
function parseWorkspaceId(value, field = 'workspace_id') {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a UUID`, field);
  if (value === 'undefined' || value === 'null') return undefined;
  if (!UUID_RE.test(value)) throw new ValidationError(`${field} must be a UUID`, field);
  return value;
}

/** Optional positive-integer param (page / per_page). */
function parsePositiveInt(value, field) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !POSITIVE_INT_RE.test(value)) {
    throw new ValidationError(`${field} must be a positive integer`, field);
  }
  return parseInt(value, 10);
}

module.exports = { parseIsRead, parseWorkspaceId, parsePositiveInt, UUID_RE };
