// src/utils/select-all.js
//
// PostgREST silently truncates any response above its `db-max-rows` setting (1000 by
// default on Supabase). A summary or carry-forward calculated from a truncated ledger is
// quietly wrong, with no error to notice (audit SE-1). Use this for reads that feed a SUM.
//
//   const { data, error } = await selectAll(() =>
//     supabaseAdmin.from('ledger_entries').select('base_amount').eq('container_id', id));
//
// `build` must return a FRESH query each call. Rows are paged in a stable order (id).
const PAGE_SIZE = 1000;

async function selectAll(build, pageSize = PAGE_SIZE) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().order('id', { ascending: true }).range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return { data: rows, error: null };
}

module.exports = { selectAll, PAGE_SIZE };
