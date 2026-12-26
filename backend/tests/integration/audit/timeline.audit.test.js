// Timeline audit regressions against the real app, Postgres, PostgREST and Redis.
// Only auth.getUser and Storage are stubbed.
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { getTestApp } = require('../../helpers/testApp');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { mockAuthenticatedRequest } = require('../../helpers/authHelper');
const { seedWorkspaceWithAdmin, cleanupWorkspace } = require('../../helpers/dbHelper');
const { buildContainer, buildMilestone } = require('../../fixtures/factories');

describe('Timeline audit regressions', () => {
  const app = getTestApp();
  const seeded = [];
  let A; let B;
  let signingFails = false;

  async function tenant() {
    const { workspace, user, member } = await seedWorkspaceWithAdmin(supabaseAdmin);
    seeded.push(workspace.id);
    const { authHeader } = mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email });
    return { ws: workspace.id, member: member.id, auth: authHeader, user };
  }
  const as = (t) => {
    mockAuthenticatedRequest({ supabaseAdmin, userId: t.user.id, email: t.user.email });
    const run = (method, url) => request(app)[method](`/v1/workspaces/${t.ws}${url}`).set('Authorization', t.auth);
    return { get: (u) => run('get', u), post: (u) => run('post', u), patch: (u) => run('patch', u), del: (u) => run('delete', u) };
  };
  async function insert(table, row) {
    const { error } = await supabaseAdmin.from(table).insert(row);
    if (error) throw new Error(error.message);
    return row;
  }
  const milestone = (t, extra = {}) => insert('milestones', buildMilestone({ workspace_id: t.ws, created_by: t.member, ...extra }));
  const event = (t, extra = {}) => insert('containers', buildContainer({ workspace_id: t.ws, created_by: t.member, status: 'completed', completed_at: '2026-06-06T12:00:00.123456+00:00', ...extra }));
  const row = async (id) => (await supabaseAdmin.from('milestones').select('*').eq('id', id).single()).data;
  const photoPath = (t, m, name) => `workspaces/${t.ws}/milestones/${m.id}/${name}`;
  const photo = (p) => ({ file_path: p, name: 'a.png', size: 10, mime_type: 'image/png' });

  async function walk(t, limit) {
    const seen = [];
    let cursor = {};
    for (let page = 0; page < 60; page += 1) {
      const query = new URLSearchParams({ limit: String(limit) });
      for (const [k, v] of Object.entries(cursor)) if (v) query.set(k, v);
      const res = await as(t).get(`/timeline?${query}`);
      expect(res.status).toBe(200);
      seen.push(...res.body.data.items.map((i) => i.reference_id));
      if (!res.body.data.has_more) return seen;
      cursor = res.body.data.next_cursor;
    }
    throw new Error('pagination did not terminate');
  }

  beforeAll(async () => {
    Object.defineProperty(supabaseAdmin, 'storage', {
      configurable: true,
      get: () => ({
        from: () => ({
          createSignedUrls: async (paths) => (signingFails
            ? { data: null, error: { message: 'storage down' } }
            : { data: paths.map((p) => ({ path: p, signedUrl: `https://storage.test/sign/${p}?token=t`, error: null })), error: null }),
          createSignedUploadUrl: async (p) => ({ data: { signedUrl: `https://storage.test/upload/${p}` }, error: null }),
        }),
      }),
    });
    A = await tenant();
    B = await tenant();
  });
  afterEach(() => { signingFails = false; });
  afterAll(async () => {
    for (const id of seeded) await cleanupWorkspace(supabaseAdmin, id).catch(() => {});
  });

  describe('TL-01: empty or unknown-only PATCH is scoped', () => {
    it.each([['empty', {}], ['unknown-only', { nope: 1 }]])('%s body: own row 200; foreign, deleted and unknown 404', async (_n, body) => {
      const mine = await milestone(A);
      const theirs = await milestone(B, { title: 'B private' });
      const gone = await milestone(A, { deleted_at: new Date().toISOString() });

      const own = await as(A).patch(`/milestones/${mine.id}`).send(body);
      expect(own.status).toBe(200);
      expect(own.body.data.milestone.id).toBe(mine.id);

      for (const id of [theirs.id, gone.id, '00000000-0000-4000-8000-000000000000']) {
        const res = await as(A).patch(`/milestones/${id}`).send(body);
        expect(res.status).toBe(404);
        expect(JSON.stringify(res.body)).not.toContain('B private');
      }
      expect((await row(theirs.id)).title).toBe('B private');
    });
  });

  it.each(['birth', 'graduation', 'wedding', 'death', 'migration', 'achievement', 'custom'])(
    'TL-06: "%s" is returned by the timeline and survives a title-only edit', async (type) => {
      const t = await tenant();
      const m = await milestone(t, { milestone_type: type });
      expect((await as(t).get('/timeline')).body.data.items[0].milestone_type).toBe(type);
      await as(t).patch(`/milestones/${m.id}`).send({ title: 'Renamed' }).expect(200);
      expect((await row(m.id)).milestone_type).toBe(type);
    });

  it('TL-07: stored bare paths are returned signed by the timeline, GET and dashboard; the row keeps the path', async () => {
    const t = await tenant();
    const m = await milestone(t);
    const p = photoPath(t, m, 'old.png');
    await supabaseAdmin.from('milestones').update({ photos: [{ url: p, name: 'old.png', size: 1, mime_type: 'image/png' }] }).eq('id', m.id);

    const signed = `https://storage.test/sign/${p}?token=t`;
    expect((await as(t).get('/timeline')).body.data.items[0].photos[0].url).toBe(signed);
    expect((await as(t).get(`/milestones/${m.id}`)).body.data.milestone.photos[0].url).toBe(signed);
    const dash = await as(t).get('/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.data.recent_milestones[0].cover_photo.url).toBe(signed);
    expect((await row(m.id)).photos[0].url).toBe(p);

  });

  it('a Storage signing outage hides photos but does not fail reads or committed writes', async () => {
    const t = await tenant();
    const m = await milestone(t);
    const p = photoPath(t, m, 'old.png');
    await supabaseAdmin.from('milestones').update({ photos: [{ url: p, name: 'old.png', size: 1, mime_type: 'image/png' }] }).eq('id', m.id);
    signingFails = true;

    const timeline = await as(t).get('/timeline');
    expect(timeline.status).toBe(200);
    expect(timeline.body.data.items[0].photos[0]).toMatchObject({ url: null, unavailable: true });
    expect((await as(t).get(`/milestones/${m.id}`)).status).toBe(200);
    expect((await as(t).get('/dashboard')).status).toBe(200);

    await as(t).patch(`/milestones/${m.id}`).send({ title: 'Saved during outage' }).expect(200);
    expect((await row(m.id)).title).toBe('Saved during outage');
    const { data: log } = await supabaseAdmin.from('audit_log').select('action').eq('workspace_id', t.ws);
    expect(log.map((l) => l.action)).toContain('milestone.updated');
  });

  it('TL-04/TL-05: rows sharing a date (and a timestamp) are each returned exactly once', async () => {
    const t = await tenant();
    const expected = [];
    for (let i = 0; i < 7; i += 1) expected.push((await milestone(t, { milestone_date: '2026-06-06' })).id);
    for (let i = 0; i < 5; i += 1) expected.push((await event(t)).id);
    for (const limit of [1, 2, 5, 12, 13]) {
      const seen = await walk(t, limit);
      expect(seen).toHaveLength(12);
      expect(new Set(seen)).toEqual(new Set(expected));
    }
  });

  it('TL-05: has_more is false for exactly `limit` rows and true for one more', async () => {
    const t = await tenant();
    await milestone(t); await event(t);
    expect((await as(t).get('/timeline?limit=3')).body.data.has_more).toBe(false);
    expect((await as(t).get('/timeline?limit=2')).body.data.has_more).toBe(false);
    await milestone(t);
    expect((await as(t).get('/timeline?limit=2')).body.data.has_more).toBe(true);
  });

  it.each(['limit=-5', 'limit=0', 'limit=101', 'limit=abc', 'limit=2.5', 'limit=1&limit=2', 'before=not-a-date', 'before=2026-02-30',
    'before_milestone=2026-05-05%7C', 'before_milestone=%7C00000000-0000-4000-8000-000000000000', 'before_milestone=2026-05-05%7Cx',
    'before_container=2026-05-05%22)%2Cid.neq.x'])('TL-03: ?%s is a 400', async (q) => {
    expect((await as(A).get(`/timeline?${q}`)).status).toBe(400);
  });

  it.each(['     ', '\t\t', '\n'])('TL-09: whitespace title %j is rejected on create and edit', async (title) => {
    const m = await milestone(A);
    await as(A).post('/milestones').send({ title, milestone_date: '2026-01-01' }).expect(400);
    await as(A).patch(`/milestones/${m.id}`).send({ title }).expect(400);
    expect((await row(m.id)).title).toBe(m.title);
  });

  it.each(['a.png?download=1', 'sub/dir/a.png', 'my photo (1).png', '%2e%2e%2fother.png'])('TL-10: confirm rejects "%s"', async (name) => {
    const m = await milestone(A);
    const res = await as(A).post(`/milestones/${m.id}/photos/confirm`).send(photo(photoPath(A, m, name)));
    expect(res.status).toBe(400);
    expect((await row(m.id)).photos).toHaveLength(0);
  });

  it('TL-11: upload URL is 404 for foreign, deleted and unknown milestones', async () => {
    const theirs = await milestone(B);
    const gone = await milestone(A, { deleted_at: new Date().toISOString() });
    for (const id of [theirs.id, gone.id, '00000000-0000-4000-8000-000000000000']) {
      const res = await as(A).post(`/milestones/${id}/photos/upload-url`).send({ filename: 'a.png', content_type: 'image/png', file_size: 10 });
      expect(res.status).toBe(404);
      expect(res.body.data).toBeUndefined();
    }
  });

  it('TL-08: eight simultaneous confirmations keep all eight photos, five times over', async () => {
    for (let round = 0; round < 5; round += 1) {
      const m = await milestone(A);
      as(A);
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => request(app)
        .post(`/v1/workspaces/${A.ws}/milestones/${m.id}/photos/confirm`).set('Authorization', A.auth)
        .send(photo(photoPath(A, m, `p${i}.png`)))));
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
      expect((await row(m.id)).photos).toHaveLength(8);
    }
  });

  it('TL-14: the same path attaches once, sequentially or concurrently', async () => {
    const m = await milestone(A);
    const body = photo(photoPath(A, m, 'same.png'));
    as(A);
    const send = () => request(app).post(`/v1/workspaces/${A.ws}/milestones/${m.id}/photos/confirm`).set('Authorization', A.auth).send(body);
    const statuses = (await Promise.all(Array.from({ length: 6 }, send))).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409, 409, 409, 409, 409]);
    expect((await send()).status).toBe(409);
    expect((await row(m.id)).photos).toHaveLength(1);
  });

  it('TL-08: the database function refuses foreign and deleted milestones', async () => {
    const theirs = await milestone(B);
    const gone = await milestone(A, { deleted_at: new Date().toISOString() });
    for (const m of [theirs, gone]) {
      const { data, error } = await supabaseAdmin.rpc('append_milestone_photo', { p_workspace_id: A.ws, p_milestone_id: m.id, p_photo: { url: 'x.png' } });
      expect(error).toBeNull();
      expect(data).toEqual({ status: 'not_found' });
      expect((await row(m.id)).photos).toHaveLength(0);
    }
  });

  it('TL-12: a manual "<event> completed" milestone and the event are both listed', async () => {
    const t = await tenant();
    const c = await event(t, { name: 'Wedding' });
    const m = await milestone(t, { title: 'Wedding completed', milestone_date: '2026-06-06' });
    const ids = (await as(t).get('/timeline')).body.data.items.map((i) => i.reference_id);
    expect(ids.sort()).toEqual([c.id, m.id].sort());
  });

  it('TL-12: migration 003 retires only the fingerprint the old code wrote, and is repeatable', async () => {
    const { Client } = require('pg');
    const t = await tenant();
    const at = new Date().toISOString();
    await event(t, { name: 'Reunion', completed_at: at, outcome_details: 'Great day' });
    const day = at.slice(0, 10);
    const base = { title: 'Reunion completed', milestone_date: day, milestone_type: 'custom', description: 'Great day', created_at: at, updated_at: at };
    const legacy = await milestone(t, base);
    const manual = await milestone(t, { ...base, description: 'My own notes' });
    const later = await milestone(t, { ...base, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' });

    const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await client.connect();
    const sql = fs.readFileSync(path.join(__dirname, '../../../../migrations/003_retire_legacy_completion_milestones.sql'), 'utf8');
    try { await client.query(sql); await client.query(sql); } finally { await client.end(); }

    expect((await row(legacy.id)).deleted_at).not.toBeNull();
    expect((await row(manual.id)).deleted_at).toBeNull();
    expect((await row(later.id)).deleted_at).toBeNull();
    const log = await supabaseAdmin.from('audit_log').select('id').eq('target_id', legacy.id);
    expect(log.data).toHaveLength(1);
  });

  it('TL-25: completed history survives archive, delete and restore; never-completed stays hidden', async () => {
    const t = await tenant();
    const done = await event(t);
    const never = await event(t, { status: 'active', completed_at: null });
    const listed = async () => (await as(t).get('/timeline')).body.data.items.map((i) => i.reference_id);

    expect(await listed()).toEqual([done.id]);
    await as(t).post(`/containers/${done.id}/archive`).expect(200);
    await as(t).post(`/containers/${never.id}/archive`).expect(200);
    expect(await listed()).toEqual([done.id]);
    await as(t).del(`/containers/${done.id}`).expect(200);
    expect(await listed()).toEqual([]);
    await as(t).post(`/containers/${done.id}/restore`).expect(200);
    expect(await listed()).toEqual([done.id]);
  });

  it('TL-24 and A-3: each write refreshes the dashboard at once and is audit-logged', async () => {
    const t = await tenant();
    const recent = async () => (await as(t).get('/dashboard')).body.data.recent_milestones.map((m) => m.title);
    expect(await recent()).toEqual([]);
    const created = await as(t).post('/milestones').send({ title: 'First', milestone_date: '2026-01-01' }).expect(201);
    const { id } = created.body.data.milestone;
    expect(await recent()).toEqual(['First']);
    await as(t).patch(`/milestones/${id}`).send({ title: 'Second' }).expect(200);
    expect(await recent()).toEqual(['Second']);
    await as(t).post(`/milestones/${id}/photos/confirm`).send(photo(photoPath(t, { id }, 'z.png'))).expect(200);
    await as(t).del(`/milestones/${id}`).expect(204);
    expect(await recent()).toEqual([]);

    const { data } = await supabaseAdmin.from('audit_log').select('action, metadata').eq('target_id', id).order('created_at');
    expect(data.map((a) => a.action)).toEqual(['milestone.created', 'milestone.updated', 'milestone.photo_added', 'milestone.deleted']);
    expect(JSON.stringify(data)).not.toMatch(/token=|workspaces\//);
  });

  it('DELETE of an unknown, foreign or already deleted milestone is 404', async () => {
    const theirs = await milestone(B);
    const mine = await milestone(A);
    await as(A).del(`/milestones/${theirs.id}`).expect(404);
    await as(A).del('/milestones/00000000-0000-4000-8000-000000000000').expect(404);
    await as(A).del(`/milestones/${mine.id}`).expect(204);
    await as(A).del(`/milestones/${mine.id}`).expect(404);
    expect((await row(theirs.id)).deleted_at).toBeNull();
  });

  it('concurrent edit, photo confirm and delete never revive or corrupt the row', async () => {
    for (let round = 0; round < 8; round += 1) {
      const m = await milestone(A, { title: 'Before' });
      as(A);
      const base = `/v1/workspaces/${A.ws}/milestones/${m.id}`;
      const [edit, confirm, del] = await Promise.all([
        request(app).patch(base).set('Authorization', A.auth).send({ title: 'After' }),
        request(app).post(`${base}/photos/confirm`).set('Authorization', A.auth).send(photo(photoPath(A, m, 'r.png'))),
        request(app).delete(base).set('Authorization', A.auth),
      ]);
      expect(del.status).toBe(204);
      expect([200, 404]).toContain(edit.status);
      expect([200, 404]).toContain(confirm.status);
      const after = await row(m.id);
      expect(after.deleted_at).not.toBeNull();
      expect(after.title).toBe(edit.status === 200 ? 'After' : 'Before');
      expect(after.photos).toHaveLength(confirm.status === 200 ? 1 : 0);
    }
  });
});
