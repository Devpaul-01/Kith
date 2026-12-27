// tests/integration/routes/dispute.security.test.js
//
// Adversarial tests for the Disputes endpoints: authentication, workspace
// isolation, IDOR, role checks, mass assignment, hostile input, and access
// after membership changes. Real Express app + real Postgres + real Redis.

const { createDisputeHarness } = require('../../helpers/disputeHarness');

describe('Disputes security (real app + real Postgres)', () => {
  let h;
  let A; // workspace A with an open dispute raised by A.raiser
  let B; // unrelated workspace B
  beforeAll(async () => {
    h = createDisputeHarness();
    A = await h.seedOpenDispute({ raiserName: 'Raiser A' });
    B = await h.seedOpenDispute({ raiserName: 'Raiser B' });
  });
  afterAll(async () => { await h.cleanup(); });

  const api = () => h.request(h.app);

  describe('authentication', () => {
    it.each([
      ['get', '/disputes'],
      ['get', '/disputes/mine'],
      ['get', '/disputes/:id'],
      ['post', '/disputes/:id/note'],
      ['post', '/disputes/:id/resolve'],
    ])('%s %s without a token is 401', async (method, path) => {
      const url = `/v1/workspaces/${A.tenant.workspace.id}${path.replace(':id', A.dispute.id)}`;
      expect((await api()[method](url).send({})).status).toBe(401);
    });

    it('raise without a token is 401', async () => {
      const res = await api()
        .post(`/v1/workspaces/${A.tenant.workspace.id}/containers/${A.container.id}/ledger/${A.entry.id}/dispute`)
        .send({ reason: 'no token at all' });
      expect(res.status).toBe(401);
    });
  });

  describe('workspace isolation', () => {
    it('an admin of B cannot read, note or resolve A\'s dispute through B\'s workspace path', async () => {
      expect((await h.getReq(B.tenant, A.dispute.id, B.admin)).status).toBe(404);
      expect((await h.noteReq(B.tenant, A.dispute.id, B.admin, 'cross-tenant')).status).toBe(404);
      expect((await h.resolveReq(B.tenant, A.dispute.id, B.admin)).status).toBe(404);
      const row = await h.dbDispute(A.dispute.id);
      expect(row.status).toBe('open');
      expect(row.notes).toEqual([]);
    });

    it('an admin of B is not a member of A, so A\'s paths are closed to them', async () => {
      expect((await h.getReq(A.tenant, A.dispute.id, B.admin)).status).toBe(404);
      expect((await h.listReq(A.tenant, B.admin)).status).toBe(404);
      expect((await h.mineReq(A.tenant, B.admin)).status).toBe(404);
      expect((await h.resolveReq(A.tenant, A.dispute.id, B.admin)).status).toBe(404);
    });

    it('list and mine never include another workspace\'s disputes', async () => {
      const list = await h.listReq(B.tenant, B.admin);
      expect(list.body.data.disputes.map((d) => d.id)).toEqual([B.dispute.id]);
      expect(JSON.stringify(list.body)).not.toContain(A.dispute.id);
      expect((await h.mineReq(B.tenant, B.raiser)).body.data.disputes.map((d) => d.id)).toEqual([B.dispute.id]);
    });

    it('cannot raise against another workspace\'s entry or container through own workspace', async () => {
      const entry = await h.seedConfirmedEntry(A.tenant, A.container, A.raiser);
      // own workspace, foreign container + foreign entry
      const viaForeignContainer = await h.raiseReq(B.tenant, A.container, entry, B.admin);
      expect(viaForeignContainer.status).toBe(404);
      // own workspace, own container, foreign entry
      const viaOwnContainer = await h.raiseReq(B.tenant, B.container, entry, B.admin);
      expect(viaOwnContainer.status).toBe(404);
      expect((await h.dbEntry(entry.id)).status).toBe('confirmed');
    });
  });

  describe('roles and ownership inside one workspace', () => {
    let bystander;
    beforeAll(async () => { bystander = await h.addMember(A.tenant, { displayName: 'Bystander' }); });

    it('another member cannot read, note or resolve the dispute, or list disputes', async () => {
      expect((await h.getReq(A.tenant, A.dispute.id, bystander)).status).toBe(403);
      expect((await h.noteReq(A.tenant, A.dispute.id, bystander, 'let me in')).status).toBe(403);
      expect((await h.resolveReq(A.tenant, A.dispute.id, bystander)).status).toBe(403);
      expect((await h.listReq(A.tenant, bystander)).status).toBe(403);
      expect((await h.mineReq(A.tenant, bystander)).body.data.disputes).toEqual([]);
    });

    it('the raiser cannot resolve their own dispute', async () => {
      expect((await h.resolveReq(A.tenant, A.dispute.id, A.raiser, { outcome: 'payment_invalid' })).status).toBe(403);
      expect((await h.dbDispute(A.dispute.id)).status).toBe('open');
    });

    it('a member cannot raise a dispute on someone else\'s entry', async () => {
      const entry = await h.seedConfirmedEntry(A.tenant, A.container, A.raiser);
      const res = await h.raiseReq(A.tenant, A.container, entry, bystander);
      expect(res.status).toBe(403);
      expect((await h.dbEntry(entry.id)).status).toBe('confirmed');
    });

    it('a contributor whose entry was disputed BY AN ADMIN still gets 403 (current rule, see audit A1)', async () => {
      const entry = await h.seedConfirmedEntry(A.tenant, A.container, A.raiser);
      const raised = await h.raiseReq(A.tenant, A.container, entry, A.admin);
      expect(raised.status).toBe(201);
      expect((await h.getReq(A.tenant, raised.body.data.dispute.id, A.raiser)).status).toBe(403);
    });

    it.each(['pending', 'proof_uploaded', 'disputed'])('an entry in status %s cannot be disputed', async (status) => {
      const extra = status === 'disputed' ? {} : { confirmed_at: null, confirmed_by: null };
      const entry = await h.seedConfirmedEntry(A.tenant, A.container, A.raiser, { status, ...extra });
      expect((await h.raiseReq(A.tenant, A.container, entry, A.raiser)).status).toBe(422);
    });
  });

  describe('activity log (members have a limited view of it)', () => {
    it('admins see dispute activity; other members and the raiser do not', async () => {
      const C = await h.seedOpenDispute();
      await h.resolveReq(C.tenant, C.dispute.id, C.admin);
      const bystander = await h.addMember(C.tenant);
      const log = (caller, query = '') => api()
        .get(`/v1/workspaces/${C.tenant.workspace.id}/audit-log${query}`).set('Authorization', caller.authHeader);

      const asAdmin = await log(C.admin);
      expect(asAdmin.status).toBe(200);
      expect(JSON.stringify(asAdmin.body)).toContain('dispute.resolved');

      for (const who of [bystander, C.raiser]) {
        for (const query of ['', '?action=dispute.raised', '?action=dispute.resolved']) {
          const res = await log(who, query);
          expect(JSON.stringify(res.body)).not.toMatch(/dispute\.(raised|resolved)"|Bayo Raiser|ruled invalid|confirmed valid/);
        }
      }
    });
  });

  describe('evidence (payment proofs on a disputed entry)', () => {
    let C;
    let bystander;
    const proofPath = (t) => `/v1/workspaces/${t.workspace.id}/containers/${C.container.id}/ledger/${C.entry.id}`;
    beforeAll(async () => {
      C = await h.seedOpenDispute({ entryOverrides: { proofs: [{ url: 'proofs/receipt.png', name: 'receipt.png' }] } });
      bystander = await h.addMember(C.tenant);
    });

    it('another member cannot fetch or remove it', async () => {
      expect((await api().get(`${proofPath(C.tenant)}/proof-url`).set('Authorization', bystander.authHeader)).status).toBe(403);
      expect((await api().delete(`${proofPath(C.tenant)}/proof/0`).set('Authorization', bystander.authHeader)).status).toBe(403);
    });

    it('another workspace cannot reach it through either path', async () => {
      expect((await api().get(`${proofPath(C.tenant)}/proof-url`).set('Authorization', B.admin.authHeader)).status).toBe(404);
      expect((await api().get(`${proofPath(B.tenant)}/proof-url`).set('Authorization', B.admin.authHeader)).status).toBe(404);
    });

    it('the person who disputed cannot remove the evidence while the entry is disputed', async () => {
      const res = await api().delete(`${proofPath(C.tenant)}/proof/0`).set('Authorization', C.raiser.authHeader);
      expect(res.status).toBe(403);
      expect((await h.dbEntry(C.entry.id)).proofs).toHaveLength(1);
    });
  });

  describe('mass assignment', () => {
    it('raise ignores client-supplied owner, status, outcome and workspace', async () => {
      const entry = await h.seedConfirmedEntry(A.tenant, A.container, A.raiser);
      const res = await api()
        .post(`/v1/workspaces/${A.tenant.workspace.id}/containers/${A.container.id}/ledger/${entry.id}/dispute`)
        .set('Authorization', A.raiser.authHeader)
        .send({
          reason: 'Trying to smuggle fields', raised_by: A.admin.member.id, status: 'resolved',
          outcome: 'payment_invalid', workspace_id: B.tenant.workspace.id,
        });
      expect(res.status).toBe(201);
      const row = await h.dbDispute(res.body.data.dispute.id);
      expect(row).toMatchObject({
        raised_by: A.raiser.member.id, status: 'open', outcome: null, workspace_id: A.tenant.workspace.id,
      });
    });

    it('resolve ignores client-supplied resolver, timestamps and notes', async () => {
      const C = await h.seedOpenDispute();
      const res = await h.resolveReq(C.tenant, C.dispute.id, C.admin, {
        resolved_by: C.raiser.member.id, resolved_at: '1999-01-01T00:00:00Z', notes: [{ note: 'forged' }],
      });
      expect(res.status).toBe(200);
      const row = await h.dbDispute(C.dispute.id);
      expect(row.resolved_by).toBe(C.admin.member.id);
      expect(row.resolved_at.getFullYear()).toBeGreaterThan(2000);
      expect(row.notes).toEqual([]);
    });
  });

  describe('hostile and malformed input', () => {
    it.each(['not-a-uuid', "1' OR '1'='1", '00000000-0000-0000-0000-000000000000', 'a'.repeat(500)])(
      'dispute id %s is a clean 404',
      async (id) => {
        const res = await h.getReq(A.tenant, encodeURIComponent(id), A.admin);
        expect(res.status).toBe(404);
      },
    );

    it.each([
      [{ reason: ['array', 'reason'] }], [{ reason: { $ne: null } }], [{ reason: 12345678 }], [{}],
      [{ reason: 'x'.repeat(1001) }],
    ])('raise rejects body %j with 400', async (body) => {
      const entry = await h.seedConfirmedEntry(A.tenant, A.container, A.raiser);
      const res = await api()
        .post(`/v1/workspaces/${A.tenant.workspace.id}/containers/${A.container.id}/ledger/${entry.id}/dispute`)
        .set('Authorization', A.raiser.authHeader)
        .send(body);
      expect(res.status).toBe(400);
      expect((await h.dbEntry(entry.id)).status).toBe('confirmed');
    });

    it('script/HTML is stored verbatim and served as JSON (never as HTML)', async () => {
      const C = await h.seedOpenDispute();
      const payload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
      await h.noteReq(C.tenant, C.dispute.id, C.raiser, payload);
      const res = await h.getReq(C.tenant, C.dispute.id, C.admin);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.body.data.dispute.notes[0].note).toBe(payload);
    });

    it('responses carry no e-mail addresses, user ids or push tokens', async () => {
      const C = await h.seedOpenDispute();
      await h.noteReq(C.tenant, C.dispute.id, C.raiser, 'hello');
      for (const res of [
        await h.getReq(C.tenant, C.dispute.id, C.admin),
        await h.listReq(C.tenant, C.admin),
        await h.mineReq(C.tenant, C.raiser),
      ]) {
        const body = JSON.stringify(res.body);
        for (const secret of [C.raiser.user.email, C.admin.user.email, C.raiser.user.id, C.admin.user.id]) {
          expect(body).not.toContain(secret);
        }
        expect(body).not.toMatch(/push_token|password|raised_by_member|resolved_by_member/);
      }
    });
  });

  describe('access after membership changes (cached membership must not linger)', () => {
    it('a removed member loses access to their own dispute immediately', async () => {
      const C = await h.seedOpenDispute();
      expect((await h.getReq(C.tenant, C.dispute.id, C.raiser)).status).toBe(200); // warms the cache
      const removed = await api()
        .delete(`/v1/workspaces/${C.tenant.workspace.id}/members/${C.raiser.member.id}`)
        .set('Authorization', C.admin.authHeader);
      expect([200, 204]).toContain(removed.status);
      expect((await h.getReq(C.tenant, C.dispute.id, C.raiser)).status).toBe(404);
      expect((await h.noteReq(C.tenant, C.dispute.id, C.raiser, 'still here?')).status).toBe(404);
      expect((await h.mineReq(C.tenant, C.raiser)).status).toBe(404);
      // the record itself survives the member
      const kept = await h.getReq(C.tenant, C.dispute.id, C.admin);
      expect(kept.status).toBe(200);
      expect(kept.body.data.dispute.raised_by_name).toBeTruthy();
    });

    it('a demoted admin can no longer list or resolve', async () => {
      const C = await h.seedOpenDispute();
      const second = await h.addMember(C.tenant, { role: 'admin' });
      expect((await h.listReq(C.tenant, second)).status).toBe(200); // warms the cache
      const demote = await api()
        .patch(`/v1/workspaces/${C.tenant.workspace.id}/members/${second.member.id}`)
        .set('Authorization', C.admin.authHeader)
        .send({ role: 'member' });
      expect(demote.status).toBe(200);
      expect((await h.listReq(C.tenant, second)).status).toBe(403);
      expect((await h.resolveReq(C.tenant, C.dispute.id, second)).status).toBe(403);
      expect((await h.getReq(C.tenant, C.dispute.id, second)).status).toBe(403);
      expect((await h.dbDispute(C.dispute.id)).status).toBe('open');
    });
  });
});
