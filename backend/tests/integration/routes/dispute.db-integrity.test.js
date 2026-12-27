// tests/integration/routes/dispute.db-integrity.test.js
//
// Disputes audit F12 ("no DB-level immutability for resolved disputes") and the
// database guards behind the other fixes. These talk to Postgres directly, so
// they hold even if a future code path bypasses dispute.service.js.

const { createDisputeHarness } = require('../../helpers/disputeHarness');

describe('Disputes database integrity', () => {
  let h;
  beforeAll(() => { h = createDisputeHarness(); });
  afterAll(async () => { await h.cleanup(); });

  const note = (authorId, text = 'n') => ({ id: h.crypto.randomUUID(), author_id: authorId, note: text, added_at: new Date().toISOString() });

  describe('F12: history cannot be rewritten', () => {
    it.each([
      ['reason', "reason = 'something completely different'"],
      ['raised_by', 'raised_by = $2'],
      ['ledger_entry_id', 'ledger_entry_id = gen_random_uuid()'],
      ['workspace_id', 'workspace_id = gen_random_uuid()'],
      ['raised_at', "raised_at = now() - interval '1 year'"],
    ])('%s of an OPEN dispute cannot be changed', async (_col, assignment) => {
      const { admin, dispute } = await h.seedOpenDispute();
      const params = assignment.includes('$2') ? [dispute.id, admin.member.id] : [dispute.id];
      await expect(h.sql(`UPDATE disputes SET ${assignment} WHERE id = $1`, params)).rejects.toThrow(/DISPUTE_IMMUTABLE/);
    });

    it.each([
      ['notes', `notes = notes || '[{"note":"late"}]'::jsonb`],
      ['resolution_note', "resolution_note = 'rewritten after the fact'"],
      ['outcome', "outcome = 'payment_invalid'"],
      ['status (reopen)', "status = 'open', resolved_at = NULL, resolved_by = NULL, resolution_note = NULL, outcome = NULL"],
      ['resolved_at', 'resolved_at = now()'],
    ])('a RESOLVED dispute rejects changes to %s', async (_col, assignment) => {
      const { tenant, admin, dispute } = await h.seedOpenDispute();
      expect((await h.resolveReq(tenant, dispute.id, admin)).status).toBe(200);
      const before = await h.dbDispute(dispute.id);
      await expect(h.sql(`UPDATE disputes SET ${assignment} WHERE id = $1`, [dispute.id])).rejects.toThrow(/DISPUTE_IMMUTABLE/);
      expect(await h.dbDispute(dispute.id)).toEqual(before);
    });

    it.each(['open', 'resolved'])('a %s dispute cannot be deleted', async (status) => {
      const { tenant, admin, dispute } = await h.seedOpenDispute();
      if (status === 'resolved') await h.resolveReq(tenant, dispute.id, admin);
      await expect(h.sql('DELETE FROM disputes WHERE id = $1', [dispute.id])).rejects.toThrow(/DISPUTE_IMMUTABLE/);
      expect(await h.dbDispute(dispute.id)).toBeDefined();
    });

    it('notes are append-only while open: existing notes cannot be edited or removed', async () => {
      const { raiser, dispute } = await h.seedOpenDispute();
      const first = [note(raiser.member.id, 'original')];
      await h.sql('UPDATE disputes SET notes = $2::jsonb WHERE id = $1', [dispute.id, JSON.stringify(first)]);
      // edit
      await expect(h.sql('UPDATE disputes SET notes = $2::jsonb WHERE id = $1',
        [dispute.id, JSON.stringify([{ ...first[0], note: 'tampered' }])])).rejects.toThrow(/DISPUTE_IMMUTABLE/);
      // remove
      await expect(h.sql("UPDATE disputes SET notes = '[]'::jsonb WHERE id = $1", [dispute.id])).rejects.toThrow(/DISPUTE_IMMUTABLE/);
      // replace (what the old read-modify-write lost update did)
      await expect(h.sql('UPDATE disputes SET notes = $2::jsonb WHERE id = $1',
        [dispute.id, JSON.stringify([note(raiser.member.id, 'overwrites the original')])])).rejects.toThrow(/DISPUTE_IMMUTABLE/);
      expect((await h.dbDispute(dispute.id)).notes).toEqual(first);
    });

    it('open -> resolved requires an outcome (legacy resolve_dispute_atomic can no longer bypass it)', async () => {
      const { admin, dispute, entry } = await h.seedOpenDispute();
      await expect(h.sql(
        "UPDATE disputes SET status='resolved', resolved_at=now(), resolved_by=$2, resolution_note='long enough note' WHERE id=$1",
        [dispute.id, admin.member.id])).rejects.toThrow(/DISPUTE_OUTCOME_REQUIRED/);
      await expect(h.sql('SELECT resolve_dispute_atomic($1, $2, $3, now())', [dispute.id, 'long enough note', admin.member.id]))
        .rejects.toThrow(/DISPUTE_OUTCOME_REQUIRED/);
      expect((await h.dbDispute(dispute.id)).status).toBe('open');
      expect((await h.dbEntry(entry.id)).status).toBe('disputed');
    });
  });

  describe('constraints on new rows', () => {
    async function freshEntry() {
      const tenant = await h.seedTenant();
      const raiser = await h.addMember(tenant);
      const container = await h.seedContainer(tenant, [raiser]);
      const entry = await h.seedConfirmedEntry(tenant, container, raiser);
      return { tenant, raiser, entry };
    }
    const insert = (row) => h.sql(
      `INSERT INTO disputes (workspace_id, ledger_entry_id, raised_by, reason, status, outcome)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [row.workspace_id, row.ledger_entry_id, row.raised_by, row.reason ?? 'A proper reason', row.status ?? 'open', row.outcome ?? null]);

    it('rejects a blank reason', async () => {
      const { tenant, raiser, entry } = await freshEntry();
      await expect(insert({ workspace_id: tenant.workspace.id, ledger_entry_id: entry.id, raised_by: raiser.member.id, reason: '         ' }))
        .rejects.toThrow(/DISPUTE_REASON_TOO_SHORT/);
    });

    it('rejects an outcome on an open dispute and an unknown outcome', async () => {
      const { tenant, raiser, entry } = await freshEntry();
      const row = { workspace_id: tenant.workspace.id, ledger_entry_id: entry.id, raised_by: raiser.member.id };
      await expect(insert({ ...row, outcome: 'payment_valid' })).rejects.toThrow(/disputes_open_no_outcome|DISPUTE_/);
      await expect(insert({ ...row, outcome: 'maybe' })).rejects.toThrow(/disputes_outcome_check|disputes_open_no_outcome|DISPUTE_/);
    });

    it('rejects a dispute born already resolved', async () => {
      const { tenant, raiser, entry } = await freshEntry();
      await expect(insert({ workspace_id: tenant.workspace.id, ledger_entry_id: entry.id, raised_by: raiser.member.id, status: 'resolved' }))
        .rejects.toThrow(/DISPUTE_MUST_START_OPEN/);
    });

    it('rejects a ledger entry or raiser from a different workspace', async () => {
      const one = await freshEntry();
      const two = await freshEntry();
      await expect(insert({ workspace_id: one.tenant.workspace.id, ledger_entry_id: two.entry.id, raised_by: one.raiser.member.id }))
        .rejects.toThrow(/DISPUTE_WORKSPACE_MISMATCH/);
      await expect(insert({ workspace_id: one.tenant.workspace.id, ledger_entry_id: one.entry.id, raised_by: two.raiser.member.id }))
        .rejects.toThrow(/DISPUTE_WORKSPACE_MISMATCH/);
    });

    it('keeps at most one open dispute per entry (existing unique index)', async () => {
      const { tenant, raiser, entry } = await freshEntry();
      const row = { workspace_id: tenant.workspace.id, ledger_entry_id: entry.id, raised_by: raiser.member.id };
      await insert(row);
      await expect(insert(row)).rejects.toThrow(/idx_disputes_one_open_per_entry/);
    });
  });

  describe('RPC guards hold even if the service layer is bypassed', () => {
    it('add_dispute_note_atomic: only the raiser or an admin of that workspace; never once resolved', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
      const bystander = await h.addMember(tenant);
      const other = await h.seedTenant();
      const call = (ws, author, text = 'hello') => h.sql('SELECT add_dispute_note_atomic($1,$2,$3,$4) AS d', [ws, dispute.id, author, text]);

      await expect(call(tenant.workspace.id, bystander.member.id)).rejects.toThrow(/NOT_A_PARTICIPANT/);
      await expect(call(tenant.workspace.id, other.admin.member.id)).rejects.toThrow(/NOT_A_PARTICIPANT/);
      await expect(call(other.workspace.id, other.admin.member.id)).rejects.toThrow(/DISPUTE_NOT_FOUND/);
      await expect(call(tenant.workspace.id, raiser.member.id, '   ')).rejects.toThrow(/INVALID_NOTE/);
      await expect(call(tenant.workspace.id, raiser.member.id, 'x'.repeat(1001))).rejects.toThrow(/INVALID_NOTE/);
      await call(tenant.workspace.id, raiser.member.id);
      await call(tenant.workspace.id, admin.member.id);
      expect((await h.dbDispute(dispute.id)).notes).toHaveLength(2);

      await h.resolveReq(tenant, dispute.id, admin);
      await expect(call(tenant.workspace.id, raiser.member.id)).rejects.toThrow(/DISPUTE_NOT_OPEN/);
    });

    it('resolve_dispute_with_outcome_atomic: only an active admin of the dispute\'s workspace', async () => {
      const { tenant, raiser, dispute } = await h.seedOpenDispute();
      const other = await h.seedTenant();
      const call = (resolver) => h.sql(
        "SELECT resolve_dispute_with_outcome_atomic($1, 'long enough note', $2, now(), 'payment_invalid')", [dispute.id, resolver]);
      await expect(call(raiser.member.id)).rejects.toThrow(/RESOLVER_NOT_ADMIN/);
      await expect(call(other.admin.member.id)).rejects.toThrow(/RESOLVER_NOT_ADMIN/);
      expect((await h.dbDispute(dispute.id)).status).toBe('open');
      await call(tenant.admin.member.id);
      expect((await h.dbDispute(dispute.id)).outcome).toBe('payment_invalid');
    });

    it('raise_dispute_atomic: only a confirmed entry, matching the service rule', async () => {
      const tenant = await h.seedTenant();
      const raiser = await h.addMember(tenant);
      const container = await h.seedContainer(tenant, [raiser]);
      const pending = await h.seedConfirmedEntry(tenant, container, raiser, { status: 'pending', confirmed_at: null, confirmed_by: null });
      await expect(h.sql('SELECT raise_dispute_atomic($1,$2,$3,$4)', [tenant.workspace.id, pending.id, raiser.member.id, 'a proper reason']))
        .rejects.toThrow(/ENTRY_NOT_DISPUTABLE/);
      expect((await h.dbEntry(pending.id)).status).toBe('pending');
    });
  });
});
