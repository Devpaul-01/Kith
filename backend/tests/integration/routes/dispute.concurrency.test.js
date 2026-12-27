// tests/integration/routes/dispute.concurrency.test.js
//
// Concurrency and failure-atomicity tests for disputes (audit F02 plus the
// raise/resolve races). Requests are fired in parallel against the real app so
// that the serialisation happens where it must: inside Postgres.

const { createDisputeHarness } = require('../../helpers/disputeHarness');
const notification = require('../../../src/services/notification.service');

describe('Disputes concurrency and atomicity (real Postgres)', () => {
  let h;
  beforeAll(() => { h = createDisputeHarness(); });
  afterAll(async () => { await h.cleanup(); });

  // ── F02 ────────────────────────────────────────────────────────────────────
  describe('F02: concurrent notes are never lost', () => {
    it('8 parallel notes: 8 successes and 8 stored notes, each with a distinct id', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
      const texts = Array.from({ length: 8 }, (_, i) => `parallel note ${i}`);
      const results = await Promise.all(texts.map((t, i) => h.noteReq(tenant, dispute.id, i % 2 ? admin : raiser, t)));

      expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
      const { notes } = await h.dbDispute(dispute.id);
      expect(notes.map((n) => n.note).sort()).toEqual([...texts].sort());
      expect(new Set(notes.map((n) => n.id)).size).toBe(8);
    });

    it('a note racing a resolution is either stored before it or refused; never lost, never added after', async () => {
      const outcomes = { stored: 0, refused: 0 };
      for (let i = 0; i < 6; i++) {
        const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
        const noteCall = () => h.noteReq(tenant, dispute.id, raiser, 'racing note').then((r) => r);
        const resolveCall = () => h.resolveReq(tenant, dispute.id, admin).then((r) => r);
        // alternate which request is sent first so both interleavings are exercised
        let notePromise, resolvePromise;
        if (i % 2) { notePromise = noteCall(); resolvePromise = resolveCall(); }
        else { resolvePromise = resolveCall(); notePromise = noteCall(); }
        const [noteRes, resolveRes] = await Promise.all([notePromise, resolvePromise]);

        expect(resolveRes.status).toBe(200);
        const row = await h.dbDispute(dispute.id);
        expect(row.status).toBe('resolved');
        if (noteRes.status === 200) {
          outcomes.stored += 1;
          expect(row.notes.map((n) => n.note)).toEqual(['racing note']);
          expect(new Date(row.notes[0].added_at).getTime()).toBeLessThanOrEqual(row.resolved_at.getTime()); // DB clock, taken under the lock
        } else {
          outcomes.refused += 1;
          expect(noteRes.status).toBe(422);
          expect(row.notes).toEqual([]);
        }
      }
      expect(outcomes.stored + outcomes.refused).toBe(6);
    });

    /**
     * Forces a chosen interleaving: hold the dispute's row lock, start `first`
     * and wait until it is queued on that lock, start `second` behind it, then
     * release. Postgres grants the lock in arrival order.
     */
    async function inLockOrder(disputeId, first, second) {
      const holder = await h.getPool().connect();
      const waiting = async (n) => {
        for (let i = 0; i < 200; i++) {
          const { rows } = await h.sql(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
          if (rows[0].n >= n) return;
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error(`expected ${n} requests waiting on the dispute lock`);
      };
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM disputes WHERE id = $1 FOR UPDATE', [disputeId]);
        const a = first().then((r) => r);
        await waiting(1);
        const b = second().then((r) => r);
        await waiting(2);
        await holder.query('COMMIT');
        return await Promise.all([a, b]);
      } finally {
        await holder.query('ROLLBACK').catch(() => {});
        holder.release();
      }
    }

    it('resolution gets the lock first: the queued note is refused and nothing is added', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
      const [resolveRes, noteRes] = await inLockOrder(dispute.id,
        () => h.resolveReq(tenant, dispute.id, admin),
        () => h.noteReq(tenant, dispute.id, raiser, 'arrived too late'));
      expect(resolveRes.status).toBe(200);
      expect(noteRes.status).toBe(422);
      expect((await h.dbDispute(dispute.id)).notes).toEqual([]);
    });

    it('the note gets the lock first: it is kept and the dispute then resolves', async () => {
      const { tenant, admin, raiser, dispute } = await h.seedOpenDispute();
      const [noteRes, resolveRes] = await inLockOrder(dispute.id,
        () => h.noteReq(tenant, dispute.id, raiser, 'just in time'),
        () => h.resolveReq(tenant, dispute.id, admin));
      expect(noteRes.status).toBe(200);
      expect(resolveRes.status).toBe(200);
      expect(resolveRes.body.data.dispute.notes.map((n) => n.note)).toEqual(['just in time']);
      const row = await h.dbDispute(dispute.id);
      expect(row.status).toBe('resolved');
      expect(new Date(row.notes[0].added_at).getTime()).toBeLessThanOrEqual(row.resolved_at.getTime());
    });

    it('5 parallel notes at 199/200: exactly one gets the last slot', async () => {
      const { tenant, raiser, dispute } = await h.seedOpenDispute();
      const seeded = Array.from({ length: 199 }, (_, i) => ({
        id: h.crypto.randomUUID(), author_id: raiser.member.id, note: `n${i}`, added_at: new Date().toISOString(),
      }));
      await h.sql('UPDATE disputes SET notes = $2::jsonb WHERE id = $1', [dispute.id, JSON.stringify(seeded)]);
      const results = await Promise.all(Array.from({ length: 5 }, (_, i) => h.noteReq(tenant, dispute.id, raiser, `late ${i}`)));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 422)).toHaveLength(4);
      expect((await h.dbDispute(dispute.id)).notes).toHaveLength(200);
    });
  });

  describe('raise and resolve races', () => {
    it('6 parallel raises on one entry: one dispute, one notification, one audit row', async () => {
      const tenant = await h.seedTenant();
      const raiser = await h.addMember(tenant);
      const container = await h.seedContainer(tenant, [raiser]);
      const entry = await h.seedConfirmedEntry(tenant, container, raiser);

      const results = await Promise.all(Array.from({ length: 6 }, () => h.raiseReq(tenant, container, entry, raiser)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of results.filter((x) => x.status !== 201)) expect([409, 422]).toContain(r.status);

      const { rows } = await h.sql('SELECT status FROM disputes WHERE ledger_entry_id = $1', [entry.id]);
      expect(rows).toEqual([{ status: 'open' }]);
      expect((await h.dbEntry(entry.id)).status).toBe('disputed');
      expect(await h.dbNotifications(tenant.workspace.id, 'contribution_disputed')).toHaveLength(1);
      expect(await h.dbAudit(tenant.workspace.id, 'dispute.raised')).toHaveLength(1);
    });

    it('parallel resolves with conflicting outcomes: one winner, ledger agrees with the stored outcome', async () => {
      for (let i = 0; i < 4; i++) {
        const { tenant, admin, entry, dispute } = await h.seedOpenDispute();
        const second = await h.addMember(tenant, { role: 'admin' });
        const results = await Promise.all([
          h.resolveReq(tenant, dispute.id, admin, { outcome: 'payment_valid' }),
          h.resolveReq(tenant, dispute.id, second, { outcome: 'payment_invalid' }),
          h.resolveReq(tenant, dispute.id, admin, { outcome: 'payment_invalid' }),
        ]);
        expect(results.filter((r) => r.status === 200)).toHaveLength(1);
        expect(results.filter((r) => r.status === 422)).toHaveLength(2);

        const winner = results.find((r) => r.status === 200).body.data.dispute;
        const row = await h.dbDispute(dispute.id);
        expect(row.outcome).toBe(winner.outcome);
        const { rows: reversals } = await h.sql('SELECT base_amount FROM ledger_entries WHERE corrects_entry_id = $1', [entry.id]);
        expect(reversals).toHaveLength(row.outcome === 'payment_invalid' ? 1 : 0);
        expect((await h.dbEntry(entry.id)).status).toBe('resolved');
        expect(await h.dbNotifications(tenant.workspace.id, 'dispute_resolved')).toHaveLength(1);
        expect(await h.dbAudit(tenant.workspace.id, 'dispute.resolved')).toHaveLength(1);
      }
    });
  });

  describe('failed operations leave no partial state, notification or audit trail', () => {
    /** Makes writes to ledger_entries fail for ONE workspace, to break a transaction half way. */
    async function withBrokenLedger(workspaceId, event, fn) {
      await h.sql(`CREATE OR REPLACE FUNCTION test_break_ledger() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'forced ledger failure'; END $$`);
      await h.sql(`CREATE TRIGGER trg_zz_break_ledger BEFORE ${event} ON ledger_entries FOR EACH ROW
        WHEN (NEW.workspace_id = '${workspaceId}') EXECUTE FUNCTION test_break_ledger()`);
      try {
        await fn();
      } finally {
        await h.sql('DROP TRIGGER trg_zz_break_ledger ON ledger_entries');
        await h.sql('DROP FUNCTION test_break_ledger()');
      }
    }

    it('raise: the dispute insert is rolled back when the ledger update fails', async () => {
      const tenant = await h.seedTenant();
      const raiser = await h.addMember(tenant);
      const container = await h.seedContainer(tenant, [raiser]);
      const entry = await h.seedConfirmedEntry(tenant, container, raiser);
      await withBrokenLedger(tenant.workspace.id, 'UPDATE', async () => {
        expect((await h.raiseReq(tenant, container, entry, raiser)).status).toBe(500);
      });
      const { rows } = await h.sql('SELECT 1 FROM disputes WHERE ledger_entry_id = $1', [entry.id]);
      expect(rows).toHaveLength(0);
      expect((await h.dbEntry(entry.id)).status).toBe('confirmed');
      expect(await h.dbNotifications(tenant.workspace.id, 'contribution_disputed')).toHaveLength(0);
      expect(await h.dbAudit(tenant.workspace.id, 'dispute.raised')).toHaveLength(0);
    });

    it('resolve: the status change and outcome are rolled back when the reversal cannot be written', async () => {
      const { tenant, admin, entry, dispute } = await h.seedOpenDispute();
      await withBrokenLedger(tenant.workspace.id, 'INSERT', async () => {
        const res = await h.resolveReq(tenant, dispute.id, admin, { outcome: 'payment_invalid' });
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('forced ledger failure'); // no DB internals leaked
      });
      const row = await h.dbDispute(dispute.id);
      expect(row).toMatchObject({ status: 'open', outcome: null, resolved_at: null, resolved_by: null, resolution_note: null });
      expect((await h.dbEntry(entry.id)).status).toBe('disputed');
      expect(await h.dbNotifications(tenant.workspace.id, 'dispute_resolved')).toHaveLength(0);
      expect(await h.dbAudit(tenant.workspace.id, 'dispute.resolved')).toHaveLength(0);
    });

    it('a notification outage does not turn a committed raise or resolve into an error', async () => {
      const tenant = await h.seedTenant();
      const raiser = await h.addMember(tenant);
      const container = await h.seedContainer(tenant, [raiser]);
      const entry = await h.seedConfirmedEntry(tenant, container, raiser);
      const spy = jest.spyOn(notification, 'send').mockRejectedValue(new Error('provider down'));
      try {
        const raised = await h.raiseReq(tenant, container, entry, raiser);
        expect(raised.status).toBe(201);
        const resolved = await h.resolveReq(tenant, raised.body.data.dispute.id, tenant.admin);
        expect(resolved.status).toBe(200);
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
      }
      expect(await h.dbAudit(tenant.workspace.id, 'dispute.raised')).toHaveLength(1);
      expect(await h.dbAudit(tenant.workspace.id, 'dispute.resolved')).toHaveLength(1);
    });
  });
});
