// B-04: read the row an approved action would have written. Only an exact,
// workspace-scoped read; a failed or empty read proves nothing.
const { supabaseAdmin } = require('../../config/supabase');

async function findRow(table, filters) {
  let query = supabaseAdmin.from(table).select('*');
  for (const [column, value] of Object.entries(filters)) query = query.eq(column, value);
  const { data, error } = await query.maybeSingle();
  return error ? null : data ?? null;
}

module.exports = { findRow };
