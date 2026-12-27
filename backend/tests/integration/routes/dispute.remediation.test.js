// tests/integration/routes/dispute.remediation.test.js
//
// Regression tests for the Disputes feature audit (findings F01-F10), run
// through the real Express app against a real Postgres schema. Each describe
// block is named after the finding it guards.

const { createDisputeHarness } = require('../../helpers/disputeHarness');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isIso = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

describe('Disputes remediation (real app + real Postgres)', () => {
  let h;
  beforeAll(() => { h = createDisputeHarness(); });
  afterAll(async () => { await h.cleanup(); });

  // ── F03 ────────────────────────────────────────────────────────────────────
  describe('F03: the chosen outcome is persisted and reported', () => {
    it('an open dispute has no outcome', async () => {
      const { tenant, admin, dispute } = await h.seedOpenDispute();
      const res = await h.getReq(tenant, dispute.id, admin);
      expect(res.status).toBe(200);
      expect(res.body.data.dispute.outcome).toBeNull();
    });

    it.each(['payment_valid', 'payment_invalid'])(
      '%s is stored on the dispute and returned by resolve, detail, list and mine',
      async (outcome) => {
        const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();

        const res = await h.resolveReq(tenant, dispute.id, admin, { outcome });
        expect(res.status).toBe(200);
        expect(res.body.data.dispute.outcome).toBe(outcome);

        expect((await h.dbDispute(dispute.id)).outcome).toBe(outcome);

        const detail = await h.getReq(tenant, dispute.id, raiser);
        expect(detail.body.data.dispute.outcome).toBe(outcome);

        const list = await h.listReq(tenant, admin);
        expect(list.body.data.disputes.find((d) => d.id === dispute.id).outcome).toBe(outcome);

        const mine = await h.mineReq(tenant, raiser);
        expect(mine.body.data.disputes.find((d) => d.id === dispute.id).outcome).toBe(outcome);
      },
    );

    it('payment_invalid records outcome, ledger entry and reversal id in the audit log', async () => {
      const { tenant, admin, container, entry, dispute } = await h.seedOpenDispute();
      expect((await h.resolveReq(tenant, dispute.id, admin, { outcome: 'payment_invalid' })).status).toBe(200);

      const [row] = await h.dbAudit(tenant.workspace.id, 'dispute.resolved');
      expect(row.target_id).toBe(dispute.id);
      expect(row.actor_member_id).toBe(admin.member.id);
      expect(row.metadata).toMatchObject({ outcome: 'Payment ruled invalid', ledger_entry_id: entry.id, container_id: container.id });

      const { rows: reversal } = await h.sql('SELECT id FROM ledger_entries WHERE corrects_entry_id = $1', [entry.id]);
      expect(reversal).toHaveLength(1);
      expect(row.metadata.reversal_entry_id).toBe(reversal[0].id);
    });

    it('payment_valid records the outcome and no reversal id', async () => {
      const { tenant, admin, entry, dispute } = await h.seedOpenDispute();
      expect((await h.resolveReq(tenant, dispute.id, admin, { outcome: 'payment_valid' })).status).toBe(200);
      const [row] = await h.dbAudit(tenant.workspace.id, 'dispute.resolved');
      expect(row.metadata.outcome).toBe('Payment confirmed valid');
      expect(row.metadata.reversal_entry_id ?? null).toBeNull();
      const { rows } = await h.sql('SELECT id FROM ledger_entries WHERE corrects_entry_id = $1', [entry.id]);
      expect(rows).toHaveLength(0);
    });

    it('raising a dispute records the ledger entry and container in the audit log', async () => {
      const { tenant, container, entry, raiser, dispute } = await h.seedOpenDispute();
      const [row] = await h.dbAudit(tenant.workspace.id, 'dispute.raised');
      expect(row.target_id).toBe(dispute.id);
      expect(row.actor_member_id).toBe(raiser.member.id);
      expect(row.metadata).toMatchObject({ ledger_entry_id: entry.id, container_id: container.id });
    });

    it.each([
      ['payment_valid', /payment stands/i],
      ['payment_invalid', /payment was reversed/i],
    ])('the resolution notification for %s says what was decided', async (outcome, wording) => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute({ containerName: 'Uncle Wale Burial' });
      expect((await h.resolveReq(tenant, dispute.id, admin, { outcome })).status).toBe(200);
      const rows = await h.dbNotifications(tenant.workspace.id, 'dispute_resolved');
      expect(rows).toHaveLength(1);
      expect(rows[0].recipient_id).toBe(raiser.member.id);
      expect(rows[0].reference_type).toBe('dispute');
      expect(rows[0].reference_id).toBe(dispute.id);
      expect(rows[0].body).toMatch(wording);
      expect(rows[0].body).toContain('Uncle Wale Burial');
    });
  });

  // ── F04 ────────────────────────────────────────────────────────────────────
  describe('F04: notes carry an id, an author name and a timestamp', () => {
    it('GET detail returns attributed, timestamped, uniquely identified notes', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute({ raiserName: 'Bayo Okafor' });
      expect((await h.noteReq(tenant, dispute.id, raiser, 'First: I paid this in cash.')).status).toBe(200);
      expect((await h.noteReq(tenant, dispute.id, admin, 'Second: checking the records.')).status).toBe(200);

      const res = await h.getReq(tenant, dispute.id, raiser);
      const notes = res.body.data.dispute.notes;
      expect(notes.map((n) => n.note)).toEqual(['First: I paid this in cash.', 'Second: checking the records.']);
      expect(notes.map((n) => n.member_name)).toEqual(['Bayo Okafor', 'Admin Ada']);
      expect(notes.map((n) => n.author_id)).toEqual([raiser.member.id, admin.member.id]);
      for (const n of notes) {
        expect(n.id).toMatch(UUID_RE);
        expect(isIso(n.created_at)).toBe(true);
        expect(n.added_at).toBe(n.created_at);
      }
      expect(new Set(notes.map((n) => n.id)).size).toBe(2);
    });

    it('the POST /note response uses the same note shape', async () => {
      const { tenant, raiser, dispute } = await h.seedOpenDispute({ raiserName: 'Ngozi Eze' });
      const res = await h.noteReq(tenant, dispute.id, raiser, 'A single note.');
      expect(res.status).toBe(200);
      const [note] = res.body.data.dispute.notes;
      expect(note).toMatchObject({ note: 'A single note.', member_name: 'Ngozi Eze', author_id: raiser.member.id });
      expect(note.id).toMatch(UUID_RE);
      expect(isIso(note.created_at)).toBe(true);
    });

    it('legacy notes (stored before ids existed) are still attributed and get a stable unique id', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute({ raiserName: 'Legacy Larry' });
      const legacy = [
        { author_id: raiser.member.id, note: 'old one', added_at: '2025-01-02T03:04:05.000Z' },
        { author_id: h.crypto.randomUUID(), note: 'from someone who is gone', added_at: '2025-01-03T03:04:05.000Z' },
      ];
      await h.sql('UPDATE disputes SET notes = $2::jsonb WHERE id = $1', [dispute.id, JSON.stringify(legacy)]);

      const first = (await h.getReq(tenant, dispute.id, admin)).body.data.dispute.notes;
      const second = (await h.getReq(tenant, dispute.id, admin)).body.data.dispute.notes;
      expect(first.map((n) => n.member_name)).toEqual(['Legacy Larry', 'Former member']);
      expect(first.map((n) => n.created_at)).toEqual(['2025-01-02T03:04:05.000Z', '2025-01-03T03:04:05.000Z']);
      expect(new Set(first.map((n) => n.id)).size).toBe(2);
      expect(second.map((n) => n.id)).toEqual(first.map((n) => n.id)); // stable across reads
      // reading must not rewrite the stored history
      expect((await h.dbDispute(dispute.id)).notes).toEqual(legacy);
    });

    it('a note author from another workspace is never resolved to a name', async () => {
      const other = await h.seedTenant({ adminName: 'Outsider Olu' });
      const { tenant, admin, dispute } = await h.seedOpenDispute();
      await h.sql('UPDATE disputes SET notes = $2::jsonb WHERE id = $1',
        [dispute.id, JSON.stringify([{ author_id: other.admin.member.id, note: 'x', added_at: '2025-01-01T00:00:00Z' }])]);
      const res = await h.getReq(tenant, dispute.id, admin);
      expect(res.body.data.dispute.notes[0].member_name).toBe('Former member');
      expect(JSON.stringify(res.body)).not.toContain('Outsider Olu');
    });
  });

  // ── F05 / F07 (API side of the UI contract) ────────────────────────────────
  describe('F05/F07: the payload carries the fields the UI needs, under these names', () => {
    it('detail exposes raised_at, entry.recorded_at and both amounts/currencies', async () => {
      const { tenant, admin, dispute } = await h.seedOpenDispute({
        currency: 'USD',
        entryOverrides: { original_amount: 100, original_currency: 'EUR', base_amount: 108 },
      });
      const { dispute: d, entry } = (await h.getReq(tenant, dispute.id, admin)).body.data;
      expect(isIso(d.raised_at)).toBe(true);
      expect(isIso(entry.recorded_at)).toBe(true);
      expect(d.created_at).toBeUndefined();
      expect(Number(entry.original_amount)).toBe(100);
      expect(entry.original_currency).toBe('EUR');
      expect(Number(entry.base_amount)).toBe(108);

      const [row] = (await h.listReq(tenant, admin)).body.data.disputes;
      expect(isIso(row.raised_at)).toBe(true);
      expect(Number(row.original_amount)).toBe(100);
      expect(row.original_currency).toBe('EUR');
      expect(Number(row.base_amount)).toBe(108);
    });

    it('a resolved dispute names who resolved it and when (detail)', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
      await h.resolveReq(tenant, dispute.id, admin);
      const { dispute: d } = (await h.getReq(tenant, dispute.id, raiser)).body.data;
      expect(d.resolved_by_name).toBe('Admin Ada');
      expect(isIso(d.resolved_at)).toBe(true);
    });
  });

  // ── F08 ────────────────────────────────────────────────────────────────────
  describe('F08: whitespace-only text is rejected and nothing is written', () => {
    it('raise: 400, no dispute row, entry stays confirmed', async () => {
      const tenant = await h.seedTenant();
      const raiser = await h.addMember(tenant);
      const container = await h.seedContainer(tenant, [raiser]);
      const entry = await h.seedConfirmedEntry(tenant, container, raiser);

      const res = await h.raiseReq(tenant, container, entry, raiser, '          ');
      expect(res.status).toBe(400);
      const { rows } = await h.sql('SELECT 1 FROM disputes WHERE ledger_entry_id = $1', [entry.id]);
      expect(rows).toHaveLength(0);
      expect((await h.dbEntry(entry.id)).status).toBe('confirmed');
      expect(await h.dbNotifications(tenant.workspace.id, 'contribution_disputed')).toHaveLength(0);
    });

    it('note and resolution note: 400 and the dispute is unchanged', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
      expect((await h.noteReq(tenant, dispute.id, raiser, '     ')).status).toBe(400);
      expect((await h.resolveReq(tenant, dispute.id, admin, { resolution_note: ' '.repeat(20) })).status).toBe(400);
      const row = await h.dbDispute(dispute.id);
      expect(row.status).toBe('open');
      expect(row.notes).toEqual([]);
    });

    it('stores trimmed text', async () => {
      const tenant = await h.seedTenant();
      const raiser = await h.addMember(tenant);
      const container = await h.seedContainer(tenant, [raiser]);
      const entry = await h.seedConfirmedEntry(tenant, container, raiser);
      const raised = await h.raiseReq(tenant, container, entry, raiser, '   Wrong amount recorded   ');
      expect(raised.status).toBe(201);
      const id = raised.body.data.dispute.id;
      await h.noteReq(tenant, id, raiser, '  padded note  ');
      await h.resolveReq(tenant, id, tenant.admin, { resolution_note: '   Confirmed with receipts.   ' });
      const row = await h.dbDispute(id);
      expect(row.reason).toBe('Wrong amount recorded');
      expect(row.notes[0].note).toBe('padded note');
      expect(row.resolution_note).toBe('Confirmed with receipts.');
    });
  });

  // ── F09 ────────────────────────────────────────────────────────────────────
  describe('F09: resolved disputes are closed to notes and notes are capped', () => {
    it.each(['admin', 'raiser'])('%s cannot add a note to a resolved dispute', async (who) => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
      await h.resolveReq(tenant, dispute.id, admin);
      const res = await h.noteReq(tenant, dispute.id, who === 'admin' ? admin : raiser, 'One more thing...');
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/resolved/i);
      expect((await h.dbDispute(dispute.id)).notes).toEqual([]);
    });

    it('accepts the 200th note and refuses the 201st', async () => {
      const { tenant, raiser, dispute } = await h.seedOpenDispute();
      const seeded = Array.from({ length: 199 }, (_, i) => ({
        id: h.crypto.randomUUID(), author_id: raiser.member.id, note: `n${i}`, added_at: new Date().toISOString(),
      }));
      await h.sql('UPDATE disputes SET notes = $2::jsonb WHERE id = $1', [dispute.id, JSON.stringify(seeded)]);

      expect((await h.noteReq(tenant, dispute.id, raiser, 'number 200')).status).toBe(200);
      const over = await h.noteReq(tenant, dispute.id, raiser, 'number 201');
      expect(over.status).toBe(422);
      expect(over.body.error.message).toMatch(/200/);
      expect((await h.dbDispute(dispute.id)).notes).toHaveLength(200);
    });
  });

  // ── F10 ────────────────────────────────────────────────────────────────────
  describe('F10: the admin notification names the container', () => {
    it('uses the container name, never its UUID, and reaches every admin exactly once', async () => {
      const tenant = await h.seedTenant();
      const secondAdmin = await h.addMember(tenant, { role: 'admin', displayName: 'Admin Two' });
      const raiser = await h.addMember(tenant, { displayName: 'Chidi' });
      const container = await h.seedContainer(tenant, [raiser], { name: 'Auntie 70th Birthday' });
      const entry = await h.seedConfirmedEntry(tenant, container, raiser);
      const res = await h.raiseReq(tenant, container, entry, raiser);
      expect(res.status).toBe(201);
      // the response entry keeps its previous shape (no embedded relation leaks in)
      expect(res.body.data.entry.containers).toBeUndefined();

      const rows = await h.dbNotifications(tenant.workspace.id, 'contribution_disputed');
      expect(rows.map((r) => r.recipient_id).sort()).toEqual([tenant.admin.member.id, secondAdmin.member.id].sort());
      for (const r of rows) {
        expect(r.body).toContain('Auntie 70th Birthday');
        expect(r.body).not.toContain(container.id);
        expect(r.body).toContain('Chidi');
        expect(r.reference_id).toBe(res.body.data.dispute.id);
      }
    });

    it('an idempotent retry of the same raise adds no dispute and no second notification', async () => {
      const { tenant, container, entry, raiser } = await h.seedOpenDispute();
      const retry = await h.raiseReq(tenant, container, entry, raiser);
      expect([409, 422]).toContain(retry.status);
      expect(await h.dbNotifications(tenant.workspace.id, 'contribution_disputed')).toHaveLength(1);
      expect(await h.dbAudit(tenant.workspace.id, 'dispute.raised')).toHaveLength(1);
    });
  });

  // ── F01 (API) ──────────────────────────────────────────────────────────────
  describe('F01: a member can find and read their own disputes', () => {
    it('GET /disputes/mine returns only the caller\'s disputes, newest first, without note bodies', async () => {
      const tenant = await h.seedTenant();
      const alice = await h.addMember(tenant, { displayName: 'Alice' });
      const bob = await h.addMember(tenant, { displayName: 'Bob' });
      const container = await h.seedContainer(tenant, [alice, bob]);
      const raised = [];
      for (const who of [alice, bob, alice]) {
        const entry = await h.seedConfirmedEntry(tenant, container, who);
        const res = await h.raiseReq(tenant, container, entry, who);
        raised.push({ who, id: res.body.data.dispute.id, entryId: entry.id });
      }
      await h.noteReq(tenant, raised[0].id, alice, 'a private conversation');

      const mine = await h.mineReq(tenant, alice);
      expect(mine.status).toBe(200);
      expect(mine.body.data.disputes.map((d) => d.id)).toEqual([raised[2].id, raised[0].id]);
      expect(mine.body.data.disputes.map((d) => d.ledger_entry_id)).toEqual([raised[2].entryId, raised[0].entryId]);
      expect(mine.body.meta.pagination.total).toBe(2);
      expect(JSON.stringify(mine.body)).not.toContain('a private conversation');
      expect(mine.body.data.disputes[1].note_count).toBe(1);

      expect((await h.mineReq(tenant, bob)).body.data.disputes.map((d) => d.id)).toEqual([raised[1].id]);
      expect((await h.mineReq(tenant, tenant.admin)).body.data.disputes).toEqual([]);
    });

    it('supports status filtering and pagination', async () => {
      const { tenant, admin, raiser, container, dispute } = await h.seedOpenDispute();
      await h.resolveReq(tenant, dispute.id, admin);
      const entry = await h.seedConfirmedEntry(tenant, container, raiser);
      const second = (await h.raiseReq(tenant, container, entry, raiser)).body.data.dispute;

      expect((await h.mineReq(tenant, raiser, '?status=open')).body.data.disputes.map((d) => d.id)).toEqual([second.id]);
      expect((await h.mineReq(tenant, raiser, '?status=resolved')).body.data.disputes.map((d) => d.id)).toEqual([dispute.id]);
      const page2 = await h.mineReq(tenant, raiser, '?per_page=1&page=2');
      expect(page2.body.data.disputes.map((d) => d.id)).toEqual([dispute.id]);
      expect(page2.body.meta.pagination).toMatchObject({ page: 2, per_page: 1, total: 2, total_pages: 2 });
    });
  });

  // ── List contract ──────────────────────────────────────────────────────────
  describe('list: validated filter, bounded pages, no note bodies', () => {
    it('rejects an unknown status with 400 instead of returning an empty list', async () => {
      const { tenant, admin, raiser } = await h.seedOpenDispute();
      expect((await h.listReq(tenant, admin, '?status=closed')).status).toBe(400);
      expect((await h.mineReq(tenant, raiser, "?status=open'%20OR%20'1'='1")).status).toBe(400);
      expect((await h.listReq(tenant, admin, '?status=')).body.data.disputes).toHaveLength(1);
    });

    it('a page past the end is empty with the real total, not a 500', async () => {
      const { tenant, admin, raiser } = await h.seedOpenDispute();
      for (const res of [await h.listReq(tenant, admin, '?page=9'), await h.mineReq(tenant, raiser, '?page=9&status=open')]) {
        expect(res.status).toBe(200);
        expect(res.body.data.disputes).toEqual([]);
        expect(res.body.meta.pagination.total).toBe(1);
      }
    });

    it('returns note_count, not the notes, and clamps per_page to 100', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
      await h.noteReq(tenant, dispute.id, raiser, 'one');
      await h.noteReq(tenant, dispute.id, admin, 'two');
      const res = await h.listReq(tenant, admin, '?per_page=100000');
      expect(res.body.meta.pagination.per_page).toBe(100);
      const [row] = res.body.data.disputes;
      expect(row.note_count).toBe(2);
      expect(row.notes).toBeUndefined();
    });
  });
});
