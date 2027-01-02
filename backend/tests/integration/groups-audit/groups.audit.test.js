// Regression tests for the Groups audit (findings GRP-01 … GRP-14, backend part).
//
// The audit's own test files were never committed to the repository, so these
// were written afresh from the report. They reuse its test IDs where the report
// says what an ID covered; the other numbers are new.
//
// Real Postgres + PostgREST. Faults are injected with temporary triggers and
// held transactions through a direct `pg` connection (TEST_DATABASE_URL).

const crypto = require('crypto');
const request = require('supertest');
const { Client } = require('pg');
const { getTestApp } = require('../../helpers/testApp');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { mockAuthenticatedRequest } = require('../../helpers/authHelper');
const { seedWorkspaceWithAdmin, seedAdditionalMember, seedContainerWithParticipants, cleanupWorkspace } = require('../../helpers/dbHelper');
const { buildMember } = require('../../fixtures/factories');

const DB_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres:test@localhost:54322/kith_test';

describe('Groups audit regressions', () => {
  const app = getTestApp();
  const workspaces = [];
  let db;

  beforeAll(async () => {
    db = new Client({ connectionString: DB_URL });
    await db.connect();
  });

  afterAll(async () => {
    for (const id of workspaces) await cleanupWorkspace(supabaseAdmin, id).catch(() => {});
    await db.end();
  });

  // ── helpers ───────────────────────────────────────────────────
  const authFor = (user) => mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email }).authHeader;

  async function tenant() {
    const { workspace, user, member } = await seedWorkspaceWithAdmin(supabaseAdmin);
    workspaces.push(workspace.id);
    return { ws: workspace.id, admin: member, user, auth: authFor(user) };
  }

  async function addPerson(ws, overrides = {}) {
    const { user, member } = await seedAdditionalMember(supabaseAdmin, ws, { member: { role: 'member', ...overrides } });
    return { user, member, auth: authFor(user) };
  }

  const url = (ws, path = '') => `/v1/workspaces/${ws}/groups${path}`;
  const api = (method, path, auth, body) => {
    const r = request(app)[method](path).set('Authorization', auth);
    return body === undefined ? r : r.send(body);
  };

  async function makeGroup(t, memberIds = [], extra = {}) {
    const res = await api('post', url(t.ws), t.auth, { name: `G-${crypto.randomUUID().slice(0, 8)}`, member_ids: memberIds, ...extra });
    expect(res.status).toBe(201);
    return res.body.data.group;
  }

  async function rows(groupId) {
    const { rows: r } = await db.query('SELECT workspace_member_id FROM group_members WHERE group_id = $1', [groupId]);
    return r.map((x) => x.workspace_member_id);
  }

  async function auditRows(ws, action) {
    const { rows: r } = await db.query(
      'SELECT * FROM audit_log WHERE workspace_id = $1 AND action = $2 ORDER BY created_at', [ws, action]);
    return r;
  }

  async function groupCount(ws) {
    const { rows: r } = await db.query('SELECT count(*)::int AS n FROM groups WHERE workspace_id = $1', [ws]);
    return r[0].n;
  }

  async function bulkMembers(ws, n) {
    const payload = Array.from({ length: n }, (_, i) =>
      buildMember({ workspace_id: ws, user_id: null, is_proxy: true, display_name: `Bulk ${i}` }));
    const { data, error } = await supabaseAdmin.from('workspace_members').insert(payload).select('id');
    if (error) throw new Error(error.message);
    return data.map((m) => m.id);
  }

  // Makes any group_members insert for `memberId` fail inside the database.
  async function withInsertFailure(memberId, fn) {
    const name = `test_fail_gm_${crypto.randomUUID().replace(/-/g, '')}`;
    await db.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.workspace_member_id = '${memberId}' THEN RAISE EXCEPTION 'injected insert failure'; END IF;
        RETURN NEW;
      END $$`);
    await db.query(`CREATE TRIGGER ${name} BEFORE INSERT ON public.group_members FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
    try {
      return await fn();
    } finally {
      await db.query(`DROP TRIGGER ${name} ON public.group_members`);
      await db.query(`DROP FUNCTION public.${name}()`);
    }
  }

  async function waitForLockWait() {
    for (let i = 0; i < 100; i += 1) {
      const { rows: r } = await db.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
      if (r[0].n > 0) return true;
      await new Promise((res) => setTimeout(res, 50));
    }
    return false;
  }

  // ── GRP-01 ────────────────────────────────────────────────────
  describe('GRP-01 member removal is scoped to the workspace', () => {
    async function victim() {
      const b = await tenant();
      const p = await addPerson(b.ws);
      const group = await makeGroup(b, [p.member.id]);
      return { b, p, group };
    }

    it('G-INT-01 an admin removes a member from their own group', async () => {
      const { b, p, group } = await victim();
      const res = await api('delete', url(b.ws, `/${group.id}/members/${p.member.id}`), b.auth);
      expect(res.status).toBe(204);
      expect(await rows(group.id)).toEqual([]);
      expect(await auditRows(b.ws, 'group.member_removed')).toHaveLength(1);
    });

    it('G-INT-02 a plain member of B cannot remove it through a workspace they own', async () => {
      const { b, p, group } = await victim();
      // The attacker: an ordinary member of B who is also the admin of workspace A.
      const attacker = await addPerson(b.ws);
      const a = await tenant();
      await db.query("INSERT INTO workspace_members (workspace_id, user_id, display_name, role) VALUES ($1,$2,'Attacker','admin')", [a.ws, attacker.user.id]);

      const res = await api('delete', url(a.ws, `/${group.id}/members/${p.member.id}`), attacker.auth);

      expect(res.status).toBe(404);
      expect(await rows(group.id)).toEqual([p.member.id]);
      expect(await auditRows(a.ws, 'group.member_removed')).toHaveLength(0);
    });

    it('G-INT-03 an admin of another workspace gets 404 and nothing is deleted', async () => {
      const { p, group } = await victim();
      const a = await tenant();
      const res = await api('delete', url(a.ws, `/${group.id}/members/${p.member.id}`), a.auth);
      expect(res.status).toBe(404);
      expect(await rows(group.id)).toEqual([p.member.id]);
    });

    it('G-INT-06 an ordinary member cannot remove', async () => {
      const { b, p, group } = await victim();
      const res = await api('delete', url(b.ws, `/${group.id}/members/${p.member.id}`), p.auth);
      expect(res.status).toBe(403);
      expect(await rows(group.id)).toEqual([p.member.id]);
    });

    it('G-INT-07 an unknown or malformed group id is 404 and deletes nothing', async () => {
      const { b, p, group } = await victim();
      for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
        const res = await api('delete', url(b.ws, `/${id}/members/${p.member.id}`), b.auth);
        expect(res.status).toBe(404);
      }
      expect(await rows(group.id)).toEqual([p.member.id]);
    });

    it('G-INT-08 a member id that is not in the group leaves other memberships alone', async () => {
      const { b, p, group } = await victim();
      const res = await api('delete', url(b.ws, `/${group.id}/members/${crypto.randomUUID()}`), b.auth);
      expect(res.status).toBe(204); // existing idempotent contract
      expect((await api('delete', url(b.ws, `/${group.id}/members/nope`), b.auth)).status).toBe(404);
      expect(await rows(group.id)).toEqual([p.member.id]);
    });
  });

  // ── Role matrix / workspace isolation across every group route ─
  describe('authorization matrix', () => {
    it('G-INT-09 members, deactivated admins and outsiders cannot manage groups', async () => {
      const t = await tenant();
      const p = await addPerson(t.ws);
      const group = await makeGroup(t, [p.member.id]);
      const off = await addPerson(t.ws, { role: 'admin', is_active: false });
      const outsider = await tenant();

      const calls = [
        ['post', url(t.ws), { name: 'x' }],
        ['get', url(t.ws, `/${group.id}`)],
        ['patch', url(t.ws, `/${group.id}`), { name: 'x' }],
        ['delete', url(t.ws, `/${group.id}`)],
        ['post', url(t.ws, `/${group.id}/members`), { member_ids: [p.member.id] }],
        ['delete', url(t.ws, `/${group.id}/members/${p.member.id}`)],
      ];
      for (const [method, path, body] of calls) {
        expect((await api(method, path, p.auth, body)).status).toBe(403);
        expect([403, 404]).toContain((await api(method, path, off.auth, body)).status);
        expect([403, 404]).toContain((await api(method, path, outsider.auth, body)).status);
      }
      expect((await api('get', url(t.ws), outsider.auth)).status).toBeGreaterThanOrEqual(403);
      // Listing is deliberately open to ordinary members (API_REFERENCE.md).
      expect((await api('get', url(t.ws), p.auth)).status).toBe(200);
      expect(await rows(group.id)).toEqual([p.member.id]);

      // Through their own workspace, another admin cannot reach this group.
      const foreign = url(outsider.ws, `/${group.id}`);
      expect((await api('get', foreign, outsider.auth)).status).toBe(404);
      expect((await api('delete', foreign, outsider.auth)).status).toBe(404);
      expect((await api('post', `${foreign}/members`, outsider.auth, { member_ids: [outsider.admin.id] })).status).toBe(404);
      const own = await api('get', url(outsider.ws), outsider.auth);
      expect(own.body.data.groups).toEqual([]);
    });
  });

  // ── GRP-02 ────────────────────────────────────────────────────
  describe('GRP-02 PATCH always checks ownership', () => {
    it('G-INT-04 empty PATCH on a foreign group is 404 and leaks nothing', async () => {
      const b = await tenant();
      const group = await makeGroup(b, [], { name: 'Secret name', description: 'Secret text' });
      const a = await tenant();
      const res = await api('patch', url(a.ws, `/${group.id}`), a.auth, {});
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('Secret');
    });

    it('G-INT-05 empty PATCH on an unknown id is 404, not 200 {group:null}', async () => {
      const a = await tenant();
      const res = await api('patch', url(a.ws, `/${crypto.randomUUID()}`), a.auth, {});
      expect(res.status).toBe(404);
    });

    it('G-INT-13 empty PATCH on your own group is a no-op 200 with no audit entry', async () => {
      const t = await tenant();
      const group = await makeGroup(t);
      const res = await api('patch', url(t.ws, `/${group.id}`), t.auth, {});
      expect(res.status).toBe(200);
      expect(res.body.data.group.id).toBe(group.id);
      expect(await auditRows(t.ws, 'group.updated')).toHaveLength(0);
    });

    it('G-INT-14 PATCH with fields: admin succeeds, foreign workspace 404, member 403', async () => {
      const t = await tenant();
      const p = await addPerson(t.ws);
      const group = await makeGroup(t, [], { name: 'Original' });
      const other = await tenant();
      expect((await api('patch', url(other.ws, `/${group.id}`), other.auth, { name: 'Hijack' })).status).toBe(404);
      expect((await api('patch', url(t.ws, `/${group.id}`), p.auth, { name: 'Hijack' })).status).toBe(403);
      const ok = await api('patch', url(t.ws, `/${group.id}`), t.auth, { name: '  Renamed  ' });
      expect(ok.status).toBe(200);
      expect(ok.body.data.group.name).toBe('Renamed');
    });
  });

  // ── GRP-03 ────────────────────────────────────────────────────
  describe('GRP-03 removed members drop out of groups', () => {
    async function removedScenario() {
      const t = await tenant();
      const stays = await addPerson(t.ws);
      const leaves = await addPerson(t.ws);
      const group = await makeGroup(t, [stays.member.id, leaves.member.id]);
      // Unrelated workspace + group: must be untouched.
      const other = await tenant();
      const op = await addPerson(other.ws);
      const otherGroup = await makeGroup(other, [op.member.id]);
      // Remove through the normal Members route.
      const del = await api('delete', `/v1/workspaces/${t.ws}/members/${leaves.member.id}`, t.auth);
      expect(del.status).toBeLessThan(300);
      return { t, stays, leaves, group, other, op, otherGroup };
    }

    it('G-INT-10 list shows only live members and counts them', async () => {
      const { t, stays, group, other, otherGroup } = await removedScenario();
      const res = await api('get', url(t.ws), t.auth);
      const g = res.body.data.groups.find((x) => x.id === group.id);
      expect(g.member_count).toBe(1);
      expect(g.members.map((m) => m.id)).toEqual([stays.member.id]);
      // Same fields as before: nothing extra is exposed by the filtering.
      expect(Object.keys(g.members[0]).sort()).toEqual(['avatar_url', 'display_name', 'id', 'is_proxy', 'role']);
      const o = await api('get', url(other.ws), other.auth);
      expect(o.body.data.groups.find((x) => x.id === otherGroup.id).member_count).toBe(1);
    });

    it('G-INT-11 detail omits the removed member but keeps the history row', async () => {
      const { t, stays, leaves, group } = await removedScenario();
      const res = await api('get', url(t.ws, `/${group.id}`), t.auth);
      expect(res.body.data.members.map((m) => m.id)).toEqual([stays.member.id]);
      expect((await rows(group.id)).sort()).toEqual([stays.member.id, leaves.member.id].sort());
    });

    it('G-INT-12 add-from-group adds exactly the advertised members', async () => {
      const { t, stays, group } = await removedScenario();
      const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: t.ws, createdBy: t.admin.id });
      const list = await api('get', url(t.ws), t.auth);
      const advertised = list.body.data.groups.find((x) => x.id === group.id).member_count;

      const res = await api('post', `/v1/workspaces/${t.ws}/containers/${container.id}/participants/from-group`, t.auth, { group_id: group.id });

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ added: advertised, skipped: 0 });
      const { rows: r } = await db.query('SELECT workspace_member_id FROM container_participants WHERE container_id = $1', [container.id]);
      expect(r.map((x) => x.workspace_member_id)).toEqual([stays.member.id]);
    });
  });

  // ── GRP-04 ────────────────────────────────────────────────────
  describe('GRP-04 member writes are atomic and failures surface', () => {
    it('G-INT-20 a failed member insert on create leaves no group and no audit entry', async () => {
      const t = await tenant();
      const ok = await addPerson(t.ws);
      const bad = await addPerson(t.ws);
      await withInsertFailure(bad.member.id, async () => {
        const res = await api('post', url(t.ws), t.auth, { name: 'Half', member_ids: [ok.member.id, bad.member.id] });
        expect(res.status).toBe(500);
      });
      expect(await groupCount(t.ws)).toBe(0);
      expect(await auditRows(t.ws, 'group.created')).toHaveLength(0);
    });

    it('G-INT-23 a failed insert when adding is an error, never "already in group"', async () => {
      const t = await tenant();
      const ok = await addPerson(t.ws);
      const bad = await addPerson(t.ws);
      const group = await makeGroup(t);
      await withInsertFailure(bad.member.id, async () => {
        const res = await api('post', url(t.ws, `/${group.id}/members`), t.auth, { member_ids: [ok.member.id, bad.member.id] });
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('already_in_group');
      });
      expect(await rows(group.id)).toEqual([]);
      expect(await auditRows(t.ws, 'group.members_added')).toHaveLength(0);
    });

    it('G-INT-25 creates with and without initial members', async () => {
      const t = await tenant();
      const p = await addPerson(t.ws);
      const empty = await makeGroup(t);
      const full = await makeGroup(t, [p.member.id, p.member.id]);
      expect(await rows(empty.id)).toEqual([]);
      expect(await rows(full.id)).toEqual([p.member.id]);
    });

    it('G-INT-34 mixed ids: added_count matches the database; unknown ids still count as already_in_group', async () => {
      const t = await tenant();
      const present = await addPerson(t.ws);
      const fresh = await addPerson(t.ws);
      const gone = await addPerson(t.ws);
      await db.query('UPDATE workspace_members SET deleted_at = now(), is_active = false WHERE id = $1', [gone.member.id]);
      const foreign = await tenant();
      const group = await makeGroup(t, [present.member.id]);

      const res = await api('post', url(t.ws, `/${group.id}/members`), t.auth, {
        member_ids: [present.member.id, fresh.member.id, gone.member.id, foreign.admin.id, crypto.randomUUID()],
      });

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ added_count: 1, already_in_group: 4, invalid_count: 3 });
      expect((await rows(group.id)).sort()).toEqual([present.member.id, fresh.member.id].sort());
      const audit = await auditRows(t.ws, 'group.members_added');
      expect(audit.map((a) => a.metadata.added_count)).toEqual([1]);
    });

    it('G-INT-22 accepts 500 ids and rejects 501 (and an empty list) with 400', async () => {
      const t = await tenant();
      const group = await makeGroup(t);
      const ids = await bulkMembers(t.ws, 500);

      const over = await api('post', url(t.ws, `/${group.id}/members`), t.auth, { member_ids: [...ids, t.admin.id] });
      expect(over.status).toBe(400);
      expect(over.body.error.field).toBe('member_ids');
      expect(await rows(group.id)).toHaveLength(0);
      expect((await api('post', url(t.ws, `/${group.id}/members`), t.auth, { member_ids: [] })).status).toBe(400);
      expect((await api('post', url(t.ws), t.auth, { name: 'x', member_ids: [...ids, t.admin.id] })).status).toBe(400);

      const max = await api('post', url(t.ws, `/${group.id}/members`), t.auth, { member_ids: ids });
      expect(max.status).toBe(200);
      expect(max.body.data.added_count).toBe(500);
      expect(await rows(group.id)).toHaveLength(500);
    });

    it('G-INT-24 add-from-group works for a 500-member group', async () => {
      const t = await tenant();
      const ids = await bulkMembers(t.ws, 500);
      const group = await makeGroup(t);
      await db.query(
        'INSERT INTO group_members (group_id, workspace_member_id) SELECT $1, unnest($2::uuid[])', [group.id, ids]);
      const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: t.ws, createdBy: t.admin.id });
      const res = await api('post', `/v1/workspaces/${t.ws}/containers/${container.id}/participants/from-group`, t.auth, { group_id: group.id });
      expect(res.status).toBe(200);
      expect(res.body.data.added).toBe(500);
    });

    // PostgREST cuts every response off at 1,000 rows without saying so (CI runs
    // with the same cap), so both the member read and the insert must be paged.
    it('G-INT-46 add-from-group takes everyone from a group above the row cap', async () => {
      const t = await tenant();
      const ids = await bulkMembers(t.ws, 1001);
      const group = await makeGroup(t);
      await db.query(
        'INSERT INTO group_members (group_id, workspace_member_id) SELECT $1, unnest($2::uuid[])', [group.id, ids]);
      const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: t.ws, createdBy: t.admin.id });
      const fromGroup = () => api('post', `/v1/workspaces/${t.ws}/containers/${container.id}/participants/from-group`, t.auth, { group_id: group.id });

      const res = await fromGroup();
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ added: 1001, skipped: 0 });
      const { rows: [{ n }] } = await db.query(
        'SELECT count(*)::int AS n FROM container_participants WHERE container_id = $1', [container.id]);
      expect(n).toBe(1001);

      const again = await fromGroup();
      expect(again.body.data).toMatchObject({ added: 0, skipped: 1001 });
    });
  });

  // ── GRP-08 ────────────────────────────────────────────────────
  describe('GRP-08 adding members while the group is deleted', () => {
    it('G-INT-43 delete in progress: the add waits, then answers 404', async () => {
      const t = await tenant();
      const p = await addPerson(t.ws);
      const group = await makeGroup(t);
      const deleter = new Client({ connectionString: DB_URL });
      await deleter.connect();
      try {
        await deleter.query('BEGIN');
        await deleter.query('DELETE FROM groups WHERE id = $1', [group.id]);
        const pending = api('post', url(t.ws, `/${group.id}/members`), t.auth, { member_ids: [p.member.id] }).then((r) => r);
        expect(await waitForLockWait()).toBe(true);
        await deleter.query('COMMIT');
        expect((await pending).status).toBe(404);
      } finally {
        await deleter.end();
      }
      expect(await rows(group.id)).toEqual([]);
      expect(await auditRows(t.ws, 'group.members_added')).toHaveLength(0);
    });

    it('G-INT-44 parallel add/delete only ever answers 200 or 404 and leaves no rows', async () => {
      const t = await tenant();
      const p = await addPerson(t.ws);
      for (let i = 0; i < 8; i += 1) {
        const group = await makeGroup(t);
        const [add, del] = await Promise.all([
          api('post', url(t.ws, `/${group.id}/members`), t.auth, { member_ids: [p.member.id] }),
          api('delete', url(t.ws, `/${group.id}`), t.auth),
        ]);
        expect([200, 404]).toContain(add.status);
        expect(del.status).toBe(200);
        expect(await rows(group.id)).toEqual([]);
        const after = await api('post', url(t.ws, `/${group.id}/members`), t.auth, { member_ids: [p.member.id] });
        expect(after.status).toBe(404);
      }
    });
  });

  // ── GRP-09 and the description validation gap ────────────────
  describe('GRP-09 blank descriptions are stored as null', () => {
    const cases = [['missing', undefined, null], ['null', null, null], ['empty', '', null], ['whitespace', '   ', null], ['text', 'Cousins', 'Cousins']];

    it.each(cases)('G-INT-32 create with %s description', async (_label, input, stored) => {
      const t = await tenant();
      const group = await makeGroup(t, [], input === undefined ? {} : { description: input });
      const got = await api('get', url(t.ws, `/${group.id}`), t.auth);
      expect(got.body.data.group.description).toBe(stored);
    });

    it.each(cases)('G-INT-33 update with %s description', async (_label, input, stored) => {
      const t = await tenant();
      const group = await makeGroup(t, [], { description: 'Before' });
      const body = input === undefined ? { name: 'Same' } : { description: input };
      expect((await api('patch', url(t.ws, `/${group.id}`), t.auth, body)).status).toBe(200);
      const got = await api('get', url(t.ws, `/${group.id}`), t.auth);
      expect(got.body.data.group.description).toBe(input === undefined ? 'Before' : stored);
    });

    it('G-INT-30 a NUL character in an updated description is a clear 400', async () => {
      const t = await tenant();
      const group = await makeGroup(t);
      const res = await api('patch', url(t.ws, `/${group.id}`), t.auth, { description: 'a\u0000b' });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('Text contains an unsupported character');
    });
  });

  // ── GRP-10, 11, 12 ────────────────────────────────────────────
  describe('audit entries describe what was persisted', () => {
    it('G-INT-50 (GRP-10) deletion names the group, workspace and actor', async () => {
      const t = await tenant();
      const group = await makeGroup(t, [], { name: 'Elders' });
      expect((await api('delete', url(t.ws, `/${group.id}`), t.auth)).status).toBe(200);
      const [entry, ...rest] = await auditRows(t.ws, 'group.deleted');
      expect(rest).toEqual([]);
      expect(entry).toMatchObject({ target_id: group.id, actor_member_id: t.admin.id, metadata: { name: 'Elders' } });
    });

    it('G-INT-21 (GRP-11) creation records the persisted member count', async () => {
      const t = await tenant();
      const p = await addPerson(t.ws);
      await makeGroup(t, [p.member.id, crypto.randomUUID(), crypto.randomUUID()]);
      await makeGroup(t, [p.member.id]);
      await makeGroup(t, [crypto.randomUUID()]);
      await makeGroup(t, []);
      const counts = (await auditRows(t.ws, 'group.created')).map((a) => a.metadata.initial_member_count);
      expect(counts).toEqual([1, 1, 0, 0]);
    });

    it('G-INT-51 (GRP-12) add-from-group writes exactly one entry; rejected calls write none', async () => {
      const t = await tenant();
      const p = await addPerson(t.ws);
      const group = await makeGroup(t, [p.member.id], { name: 'Aunties' });
      const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: t.ws, createdBy: t.admin.id });
      const path = `/v1/workspaces/${t.ws}/containers/${container.id}/participants/from-group`;

      expect((await api('post', path, t.auth, { group_id: crypto.randomUUID() })).status).toBe(404);
      expect(await auditRows(t.ws, 'container.participants_added')).toHaveLength(0);

      expect((await api('post', path, t.auth, { group_id: group.id })).status).toBe(200);
      const entries = await auditRows(t.ws, 'container.participants_added');
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        target_type: 'container',
        target_id: container.id,
        actor_member_id: t.admin.id,
        metadata: { added_count: 1, skipped_already_present: 0, source_group_id: group.id, group_name: 'Aunties' },
      });
    });
  });

  // ── Current product behaviour, unchanged on purpose ──────────
  describe('unchanged behaviour (product decision pending)', () => {
    it('G-INT-41 duplicate names, including by case, are still accepted', async () => {
      const t = await tenant();
      for (const name of ['Family', 'Family', 'family']) {
        expect((await api('post', url(t.ws), t.auth, { name })).status).toBe(201);
      }
      expect(await groupCount(t.ws)).toBe(3);
    });
  });
});
