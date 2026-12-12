// Financial-correctness probes. Every assertion reads Postgres directly.
const { scenario, api, db, save } = require('./lib');
const results = [];
const rec = (id, title, ok, details) => { results.push({ id, title, outcome: ok ? 'as-expected' : 'DEFECT', details }); console.log(`${ok ? 'ok    ' : 'DEFECT'} ${id} ${title}`); };
const entryBody = (amt, extra = {}) => ({ entry_type: 'contribution', original_amount: amt, original_currency: 'NGN', base_amount: amt, payment_method: 'bank_transfer', ...extra });

(async () => {
  const pg = await db();
  const q = async (sql, p) => (await pg.query(sql, p)).rows;
  const s = await scenario('fin', { members: 2, target: 50000 });
  const A = s.admin, M = s.members[0], M2 = s.members[1];
  const summary = async () => (await api('GET', `${s.base}/summary`, { token: A.token })).data;
  const paidOf = (sum, memberId) => sum.participants.find((p) => p.member_id === memberId);

  // F1 — correction semantics
  const e1 = await api('POST', `${s.base}/ledger`, { token: A.token, body: entryBody(50000, { contributor_id: M.memberId }) });
  const corr = await api('POST', `${s.base}/ledger/${e1.data.entry?.id || e1.data.id}/add-correction`, { token: A.token, body: { corrected_amount: 5000, note: 'Typo: member actually paid 5,000 not 50,000' } });
  let sm = await summary();
  rec('F1', 'Correction of a mistyped 50,000 entry to 5,000', paidOf(sm, M.memberId).confirmed_paid_base === 5000,
    { correction_status: corr.status, member_confirmed_paid_after_correction: paidOf(sm, M.memberId).confirmed_paid_base, member_status: paidOf(sm, M.memberId).status, expected: 5000,
      db_rows: await q(`select entry_type,base_amount,status,corrects_entry_id is not null as is_correction from ledger_entries where contributor_id=$1 order by recorded_at`, [M.memberId]) });

  // F2 — expense recorded against a participant
  const exp = await api('POST', `${s.base}/ledger`, { token: A.token, body: { ...entryBody(20000, { contributor_id: A.memberId }), entry_type: 'expense', note: 'Paid caterer from the pool' } });
  sm = await summary();
  rec('F2', 'Expense (money paid OUT of the pool) is not counted as a contribution', paidOf(sm, A.memberId).confirmed_paid_base === 0,
    { expense_status: exp.status, admin_confirmed_paid: paidOf(sm, A.memberId).confirmed_paid_base, admin_status: paidOf(sm, A.memberId).status, container_total_confirmed: sm.total_confirmed_base });

  // F3 — member disputes own PENDING entry, admin resolves -> counted as paid?
  const big = await api('POST', `${s.base}/ledger`, { token: M2.token, body: entryBody(1000000) });
  const bigId = big.data.entry?.id || big.data.id;
  const dis = await api('POST', `${s.base}/ledger/${bigId}/dispute`, { token: M2.token, body: { reason: 'Please look at this one' } });
  sm = await summary();
  const bigRow = (await q('select status, confirmed_by, base_amount from ledger_entries where id=$1', [bigId]))[0];
  rec('F3', 'Unconfirmed 1,000,000 entry cannot be disputed into a "paid" state (dispute on a pending entry is refused)', dis.status >= 400 && paidOf(sm, M2.memberId).confirmed_paid_base === 0,
    { submit_status: big.status, dispute_status: dis.status, db_entry: bigRow, member2_confirmed_paid: paidOf(sm, M2.memberId).confirmed_paid_base, member2_status: paidOf(sm, M2.memberId).status, container_total_confirmed: sm.total_confirmed_base });

  // F3b — confirmed payment disputed, admin rules "payment_invalid" -> must stop counting
  const cp = await api('POST', `${s.base}/ledger`, { token: A.token, body: entryBody(8000, { contributor_id: M2.memberId, note: 'f3b' }) });
  const cpId = cp.data.entry?.id || cp.data.id;
  const dis2 = await api('POST', `${s.base}/ledger/${cpId}/dispute`, { token: M2.token, body: { reason: 'This transfer never left my account' } });
  const dis2Id = dis2.data.dispute?.id || dis2.data.id;
  const noOutcome = await api('POST', `/v1/workspaces/${s.workspaceId}/disputes/${dis2Id}/resolve`, { token: A.token, body: { resolution_note: 'Looked into it, no transfer found.' } });
  const res2 = await api('POST', `/v1/workspaces/${s.workspaceId}/disputes/${dis2Id}/resolve`, { token: A.token, body: { outcome: 'payment_invalid', resolution_note: 'Looked into it, no transfer found.' } });
  sm = await summary();
  rec('F3b', 'Dispute resolved as payment_invalid stops counting (and an outcome is required)', noOutcome.status === 400 && res2.status === 200 && paidOf(sm, M2.memberId).confirmed_paid_base === 0,
    { dispute_status: dis2.status, resolve_without_outcome: noOutcome.status, resolve_invalid: res2.status, member2_confirmed_paid: paidOf(sm, M2.memberId).confirmed_paid_base,
      db_rows: await q(`select entry_type,status,base_amount from ledger_entries where note='f3b' or corrects_entry_id=$1 order by recorded_at`, [cpId]) });

  // F4 — client-controlled base_amount / arbitrary currency
  const fx = await api('POST', `${s.base}/ledger`, { token: M.token, body: { entry_type: 'contribution', original_amount: 15, original_currency: 'GBP', base_amount: 15 } });
  const fx2 = await api('POST', `${s.base}/ledger`, { token: M.token, body: { entry_type: 'contribution', original_amount: 10, original_currency: 'ZZZ', base_amount: 9999999 } });
  rec('F4', 'Server derives/validates base_amount and currency (GBP 15 must not be booked as NGN 15; ZZZ rejected)', fx.status >= 400 && fx2.status >= 400,
    { gbp15_status: fx.status, gbp15_db: (await q('select original_amount,original_currency,base_amount from ledger_entries where id=$1', [fx.data?.entry?.id || fx.data?.id || null])).at(0), zzz_status: fx2.status, zzz_db: (await q('select original_amount,original_currency,base_amount from ledger_entries where id=$1', [fx2.data?.entry?.id || fx2.data?.id || null])).at(0) });

  // F5 — editing a pending amount the way the UI does (original_amount only)
  const p1 = await api('POST', `${s.base}/ledger`, { token: M2.token, body: entryBody(1000, { note: 'f5' }) });
  const p1Id = p1.data.entry?.id || p1.data.id;
  const up = await api('PATCH', `${s.base}/ledger/${p1Id}`, { token: M2.token, body: { original_amount: 500, original_currency: 'NGN', note: 'f5 edited', payment_method: null } });
  const p1Row = (await q('select original_amount, base_amount from ledger_entries where id=$1', [p1Id]))[0];
  rec('F5', 'Editing a pending entry 1,000 -> 500 (UI payload) updates the amount used in totals', Number(p1Row.base_amount) === 500, { patch_status: up.status, db_after_edit: p1Row });

  // F6 — boundary values
  const tiny = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(0.001, { note: 'tiny' }) });
  const third = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(10.555, { note: 'third-decimal' }) });
  const huge = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(1e13, { note: 'huge' }) });
  const zero = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(0, { note: 'zero' }) });
  const neg = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(-50, { note: 'neg' }) });
  const str = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody('100', { note: 'string' }) });
  const tinyRow = (await q(`select original_amount,base_amount from ledger_entries where note='tiny' and contributor_id=$1`, [M.memberId]))[0];
  const thirdRow = (await q(`select original_amount,base_amount from ledger_entries where note='third-decimal' and contributor_id=$1`, [M.memberId]))[0];
  rec('F6a', '0.001 is rejected (otherwise stored as a 0.00 "contribution")', tiny.status >= 400 && tiny.status < 500, { status: tiny.status, db: tinyRow });
  rec('F6b', '10.555 is rejected or rounded predictably and disclosed', thirdRow ? false : third.status === 400, { status: third.status, db: thirdRow });
  rec('F6c', '1e13 returns a 4xx validation error (not 500)', huge.status >= 400 && huge.status < 500, { status: huge.status, response: huge.json });
  rec('F6d', 'zero, negative and string amounts rejected with 4xx', [zero, neg, str].every((r) => r.status >= 400 && r.status < 500), { zero: zero.status, negative: neg.status, string: str.status });

  // F7 — duplicate detection (no idempotency key — exactly what the shipped frontend sends)
  const d1 = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(7777, { note: 'dup' }) });
  const d2 = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(7777, { note: 'dup' }) });
  rec('F7a', 'Sequential identical submission flagged as duplicate (409)', d2.status === 409, { first: d1.status, second: d2.status });
  const burst = await Promise.all(Array.from({ length: 10 }, () => api('POST', `${s.base}/ledger`, { token: M2.token, body: entryBody(4321, { note: 'burst' }) })));
  const burstRows = await q(`select count(*)::int n from ledger_entries where contributor_id=$1 and base_amount=4321`, [M2.memberId]);
  rec('F7b', '10 concurrent identical submissions persist exactly one entry', burstRows[0].n === 1, { statuses: burst.map((r) => r.status), rows_persisted: burstRows[0].n });
  const near = await api('POST', `${s.base}/ledger`, { token: M2.token, body: entryBody(4321.01, { note: 'burst' }) });
  rec('F7c', 'Near-duplicate (4321.01 vs 4321) is still warned about', near.status === 409, { status: near.status, note: 'heuristic matches exact amount only' });

  // F8 — idempotency key behaviour (API clients only; the browser cannot send it, see SEC/CORS)
  const key = `audit-${Date.now()}`;
  const i1 = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(3333, { note: 'idem' }), headers: { 'x-idempotency-key': key } });
  const i2 = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(3333, { note: 'idem' }), headers: { 'x-idempotency-key': key } });
  const i3 = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(9999, { note: 'idem-different-payload' }), headers: { 'x-idempotency-key': key } });
  const iRows = await q("select count(*)::int n from ledger_entries where idempotency_key like '%:' || $1", [key]);
  const iBurstKey = `audit-burst-${Date.now()}`;
  const ib = await Promise.all(Array.from({ length: 10 }, () => api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(2222, { note: 'idem-burst' }), headers: { 'x-idempotency-key': iBurstKey } })));
  const ibRows = await q("select count(*)::int n from ledger_entries where idempotency_key like '%:' || $1", [iBurstKey]);
  rec('F8a', 'Same idempotency key replayed (sequential + 10 concurrent) stores one entry', iRows[0].n === 1 && ibRows[0].n === 1, { replay: [i1.status, i2.status], concurrent_statuses: ib.map((r) => r.status), rows: [iRows[0].n, ibRows[0].n] });
  rec('F8b', 'Reusing a key with a DIFFERENT amount is rejected rather than silently returning the old entry', i3.status === 409 || i3.status === 422, { status: i3.status, returned_amount: i3.data?.entry?.base_amount ?? i3.data?.base_amount });
  const other = await scenario('fin-other', { members: 0 });
  const xk = await api('POST', `${other.base}/ledger`, { token: other.admin.token, body: entryBody(10, { contributor_id: other.admin.memberId }), headers: { 'x-idempotency-key': key } });
  rec('F8c', 'Idempotency key that exists in ANOTHER workspace is handled cleanly', xk.status < 500, { status: xk.status, response: xk.json });

  // F9 — concurrent confirmation by two admins / confirm vs dispute race
  await api('PATCH', `/v1/workspaces/${s.workspaceId}/members/${M2.memberId}`, { token: A.token, body: { role: 'admin' } });
  await new Promise((r) => setTimeout(r, 31000)); // membership cache TTL is 30s
  const pend = await api('POST', `${s.base}/ledger`, { token: M.token, body: entryBody(1234, { note: 'race' }) });
  const pendId = pend.data.entry?.id || pend.data.id;
  const [c1, c2] = await Promise.all([
    api('POST', `${s.base}/ledger/${pendId}/confirm`, { token: A.token, body: {} }),
    api('POST', `${s.base}/ledger/${pendId}/confirm`, { token: M2.token, body: {} }),
  ]);
  const confRow = (await q('select status, confirmed_by from ledger_entries where id=$1', [pendId]))[0];
  const confAudit = await q(`select count(*)::int n from audit_log where target_id=$1 and action ilike '%confirm%'`, [pendId]);
  const confNotif = await q(`select count(*)::int n from notifications where recipient_id=$1 and type='contribution_confirmed' and created_at > now() - interval '1 minute'`, [M.memberId]);
  rec('F9', 'Two admins confirming the same entry at once: exactly one succeeds', [c1.status, c2.status].filter((x) => x === 200).length === 1,
    { statuses: [c1.status, c2.status], db: confRow, audit_rows: confAudit[0].n, member_confirmation_notifications: confNotif[0].n });

  // F10 — admin self-recorded contributions skip any second-person check
  const self = await api('POST', `${s.base}/ledger`, { token: A.token, body: entryBody(250000, { contributor_id: A.memberId, note: 'admin pays self' }) });
  const selfRow = (await q('select status, recorded_by, confirmed_by, contributor_id from ledger_entries where id=$1', [self.data.entry?.id || self.data.id]))[0];
  rec('F10', 'Admin recording a contribution for themselves is not auto-confirmed without a second admin', selfRow.status !== 'confirmed', { status: self.status, db: selfRow });

  // F11 — changing the workspace base currency after money has been recorded
  const before = await summary();
  const cur = await api('PATCH', `/v1/workspaces/${s.workspaceId}`, { token: A.token, body: { base_currency: 'USD' } });
  const wsRow = (await q('select base_currency from workspaces where id=$1', [s.workspaceId]))[0];
  rec('F11', 'Base currency cannot be switched (NGN -> USD) once ledger entries exist', cur.status >= 400, { status: cur.status, db_workspace_currency_after: wsRow.base_currency, total_confirmed_before: before.total_confirmed_base, note: 'Totals are stored as bare numbers; after the switch ₦ amounts are displayed as $' });
  await api('PATCH', `/v1/workspaces/${s.workspaceId}`, { token: A.token, body: { base_currency: 'NGN' } });

  // Cross-view consistency for the same container
  const final = await summary();
  const ledgerSum = (await api('GET', `${s.base}/ledger/summary`, { token: A.token })).data;
  const list = (await api('GET', `/v1/workspaces/${s.workspaceId}/containers`, { token: A.token })).data;
  const listed = (list.containers || list).find((c) => c.id === s.containerId);
  const dash = (await api('GET', `/v1/workspaces/${s.workspaceId}/dashboard`, { token: A.token })).data;
  const memSum = (await api('GET', `/v1/workspaces/${s.workspaceId}/members/${M.memberId}/contribution-summary`, { token: A.token })).data;
  const sqlTruth = (await q(`select coalesce(sum(base_amount) filter (where entry_type='contribution' and status='confirmed'),0)::float contributions_confirmed,
     coalesce(sum(base_amount) filter (where entry_type='expense'),0)::float expenses,
     coalesce(sum(base_amount) filter (where entry_type='correction'),0)::float corrections,
     coalesce(sum(base_amount) filter (where status in ('confirmed','resolved')),0)::float app_paid_total
     from ledger_entries where container_id=$1`, [s.containerId]))[0];
  results.push({ id: 'X1', title: 'Same container, different screens', outcome: 'info', details: { container_summary_total_confirmed: final.total_confirmed_base, ledger_summary_confirmed_total: ledgerSum.confirmed_base_total, ledger_summary_total_base_amount: ledgerSum.total_base_amount, container_list_total_confirmed: listed?.total_confirmed_base, dashboard_excerpt: JSON.stringify(dash).slice(0, 1500), member0_contribution_summary: memSum, sql_breakdown: sqlTruth } });
  console.log(JSON.stringify(results.at(-1).details, null, 1).slice(0, 2500));
  save('01-financial-probes', { scenario: { workspaceId: s.workspaceId, containerId: s.containerId }, results });
  await pg.end();
})().catch((e) => { console.error(e); process.exit(1); });
