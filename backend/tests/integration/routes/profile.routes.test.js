// tests/integration/routes/profile.routes.test.js
//
// Profile, avatar and contacts over HTTP against REAL Postgres (through PostgREST) and the real Express app.
// Faked at the edges only: Supabase Auth's getUser (as in every route test) and ONE storage bucket
// (tests/helpers/fakeStorage.js — an in-memory fake, not Supabase Storage).
//
// Covers PROF-01/02/03/04/05/06/07/08/09 end to end at the API.

const request = require('supertest');
const crypto  = require('crypto');
const { getTestApp } = require('../../helpers/testApp');
const { supabase, supabaseAdmin } = require('../../../src/config/supabase');
const { mockAuthenticatedRequest } = require('../../helpers/authHelper');
const { buildUser } = require('../../fixtures/factories');
const { createFakeBucket, PNG, JPEG, HTML } = require('../../helpers/fakeStorage');

describe('profile, avatar and contacts — /v1/auth', () => {
  const app = getTestApp();
  const bucket = createFakeBucket();
  const seeded = [];

  beforeAll(() => { // supabase-js builds a new storage client on every `.storage` access, so replace the getter.
    jest.spyOn(supabase, 'storage', 'get').mockReturnValue({ from: () => bucket.from() }); });
  afterAll(async () => {
    jest.restoreAllMocks();
    for (const id of seeded) await supabaseAdmin.from('users').delete().eq('id', id);
  });
  beforeEach(() => { bucket.heal(); bucket.calls.remove.length = 0; });

  async function actor(overrides = {}) {
    const { data: user, error } = await supabaseAdmin.from('users').insert(buildUser({
      push_token: 'secret-push-token-abcdef', push_token_platform: 'web', last_seen_at: new Date().toISOString(), ...overrides,
    })).select().single();
    if (error) throw new Error(error.message);
    seeded.push(user.id);
    const { authHeader } = mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email });
    const as = (method, url) => request(app)[method](url).set('Authorization', authHeader);
    return { user, id: user.id, as };
  }
  const avatarPath = (uid, name = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.png`) => `users/${uid}/avatars/${name}`;
  const dbRow = async (id) => (await supabaseAdmin.from('users').select('*').eq('id', id).single()).data;
  const contactRows = async (id) => (await supabaseAdmin.from('user_contacts').select('*').eq('user_id', id)).data;
  const primaryCount = (rows, type) => rows.filter((r) => r.type === type && r.is_primary).length;

  // ── PROF-01 / PROF-06 ───────────────────────────────────────────
  describe('avatar (PROF-01, PROF-06)', () => {
    it('issues an upload path in the caller\'s own folder', async () => {
      const a = await actor();
      const res = await a.as('post', '/v1/auth/avatar/upload-url').send({ filename: 'me.png', content_type: 'image/png', file_size: 1000 });
      expect(res.status).toBe(200);
      expect(res.body.data.file_path).toMatch(new RegExp(`^users/${a.id}/avatars/[\\w.-]+\\.png$`));
    });

    it('upload → PATCH profile succeeds: stored as the path, returned as a loadable URL, survives a reload (GET /me)', async () => {
      const a = await actor();
      const p = avatarPath(a.id); bucket.put(p, PNG);

      const res = await a.as('patch', '/v1/auth/profile').send({ avatar_url: p });
      expect(res.status).toBe(200);
      expect(res.body.data.user.avatar_url).toMatch(/^https:\/\/storage\.test\/sign\//);
      expect(res.body.data.user.avatar_url).toContain(p);
      expect((await dbRow(a.id)).avatar_url).toBe(p); // DB keeps the path

      const me = await a.as('get', '/v1/auth/me');
      expect(me.body.data.user.avatar_url).toContain(p);
    });

    it('replacing the avatar removes the old file only after the new one is saved', async () => {
      const a = await actor();
      const oldP = avatarPath(a.id, `${Date.now() - 1000}-old.png`); bucket.put(oldP, PNG);
      await a.as('patch', '/v1/auth/profile').send({ avatar_url: oldP }).expect(200);
      const newP = avatarPath(a.id, `${Date.now()}-new.jpg`); bucket.put(newP, JPEG);

      await a.as('patch', '/v1/auth/profile').send({ avatar_url: newP }).expect(200);

      expect((await dbRow(a.id)).avatar_url).toBe(newP);
      expect(bucket.has(newP)).toBe(true);
      expect(bucket.has(oldP)).toBe(false);
    });

    it.each([
      ['a foreign https URL', () => 'https://evil.example/pixel.png'],
      ['a javascript: URL', () => 'javascript:alert(1)'],
      ['a data: URL', () => 'data:text/html,<script>1</script>'],
      ['a plain string', () => 'not-a-url'],
      ['path traversal', (id) => `users/${id}/avatars/../../x/y.png`],
      ['the wrong folder', (id) => `users/${id}/proofs/1.png`],
    ])('rejects %s with 400 and leaves the avatar untouched', async (_l, make) => {
      const a = await actor();
      const keep = avatarPath(a.id, `${Date.now() - 5000}-keep.png`); bucket.put(keep, PNG);
      await a.as('patch', '/v1/auth/profile').send({ avatar_url: keep }).expect(200);

      const res = await a.as('patch', '/v1/auth/profile').send({ avatar_url: make(a.id) });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect((await dbRow(a.id)).avatar_url).toBe(keep);
      expect(bucket.has(keep)).toBe(true);
    });

    it('rejects another user\'s uploaded file, does not delete it, does not change the profile', async () => {
      const [a, b] = [await actor(), await actor()];
      const theirs = avatarPath(b.id); bucket.put(theirs, PNG);
      const res = await a.as('patch', '/v1/auth/profile').send({ avatar_url: theirs });
      expect(res.status).toBe(400);
      expect(bucket.has(theirs)).toBe(true);
      expect((await dbRow(a.id)).avatar_url).toBeNull();
      expect((await dbRow(b.id)).avatar_url).toBeNull();
    });

    it('rejects a path whose upload never happened, and keeps the existing avatar', async () => {
      const a = await actor();
      const keep = avatarPath(a.id, `${Date.now() - 5000}-keep.png`); bucket.put(keep, PNG);
      await a.as('patch', '/v1/auth/profile').send({ avatar_url: keep }).expect(200);
      const res = await a.as('patch', '/v1/auth/profile').send({ avatar_url: avatarPath(a.id, `${Date.now()}-ghost.png`) });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/could not read the uploaded photo/);
      expect((await dbRow(a.id)).avatar_url).toBe(keep);
    });

    // The image byte-signature check is disabled in the integration project (FILE_VERIFICATION_ENABLED=false);
    // it is covered in tests/unit/services/storage.avatar.test.js.

    it('when the save fails, the new upload is discarded and the previous avatar stays valid', async () => {
      const a = await actor();
      const keep = avatarPath(a.id, `${Date.now() - 5000}-keep.png`); bucket.put(keep, PNG);
      await a.as('patch', '/v1/auth/profile').send({ avatar_url: keep }).expect(200);
      const fresh = avatarPath(a.id); bucket.put(fresh, PNG);

      // Fail only the UPDATE on users; every read still goes to the real database.
      const realFrom = supabaseAdmin.from.bind(supabaseAdmin);
      const spy = jest.spyOn(supabaseAdmin, 'from').mockImplementation((table) => {
        const q = realFrom(table);
        if (table !== 'users') return q;
        return new Proxy(q, {
          get: (target, prop) => (prop === 'update'
            ? () => ({ eq: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: 'db down' } }) }) }) })
            : target[prop].bind(target)),
        });
      });
      const res = await a.as('patch', '/v1/auth/profile').send({ avatar_url: fresh });
      spy.mockRestore();

      expect(res.status).toBe(500);
      expect(bucket.has(fresh)).toBe(false);
      expect(bucket.has(keep)).toBe(true);
      expect((await dbRow(a.id)).avatar_url).toBe(keep);
    });

    it('sweeps an abandoned upload older than an hour on the next successful change, but not a fresh one', async () => {
      const a = await actor();
      const abandoned = avatarPath(a.id, `${Date.now() - 3 * 3600 * 1000}-abandoned.png`); bucket.put(abandoned, PNG);
      const inFlight = avatarPath(a.id, `${Date.now() - 1000}-inflight.png`); bucket.put(inFlight, PNG);
      const p = avatarPath(a.id, `${Date.now()}-new.png`); bucket.put(p, PNG);
      await a.as('patch', '/v1/auth/profile').send({ avatar_url: p }).expect(200);
      expect(bucket.has(abandoned)).toBe(false);
      expect(bucket.has(inFlight)).toBe(true);
    });

    it('a stored Google https avatar is returned as-is, and a legacy junk value renders as no avatar', async () => {
      const g = await actor({ avatar_url: 'https://lh3.googleusercontent.com/a/abc' });
      expect((await g.as('get', '/v1/auth/me')).body.data.user.avatar_url).toBe('https://lh3.googleusercontent.com/a/abc');
      const j = await actor({ avatar_url: 'javascript:alert(1)' });
      expect((await j.as('get', '/v1/auth/me')).body.data.user.avatar_url).toBeNull();
    });

    it('a missing stored object or a storage outage yields no avatar, never an error', async () => {
      const a = await actor({});
      const p = avatarPath(a.id);
      await supabaseAdmin.from('users').update({ avatar_url: p }).eq('id', a.id);
      let me = await a.as('get', '/v1/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.data.user.avatar_url).toBeNull();
      bucket.put(p, PNG); bucket.failNext('createSignedUrl');
      me = await a.as('get', '/v1/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.data.user.avatar_url).toBeNull();
    });

    it('never signs a path stored for someone else, even if a row points at it', async () => {
      const [a, b] = [await actor(), await actor()];
      const theirs = avatarPath(b.id); bucket.put(theirs, PNG);
      await supabaseAdmin.from('users').update({ avatar_url: theirs }).eq('id', a.id);
      expect((await a.as('get', '/v1/auth/me')).body.data.user.avatar_url).toBeNull();
    });

    it('requires authentication', async () => {
      await request(app).patch('/v1/auth/profile').send({ avatar_url: 'x' }).expect(401);
    });
  });

  // ── PROF-05 / PROF-07 / PROF-12 ────────────────────────────────
  describe('profile fields (PROF-05, PROF-07, PROF-12)', () => {
    it('never returns push token, platform, last_seen_at or deleted_at — on update, no-op update and /me', async () => {
      const a = await actor();
      const bad = ['push_token', 'push_token_platform', 'last_seen_at', 'deleted_at'];
      const upd = await a.as('patch', '/v1/auth/profile').send({ full_name: 'Ada Lovelace' });
      const noop = await a.as('patch', '/v1/auth/profile').send({});
      const me = await a.as('get', '/v1/auth/me');
      for (const res of [upd, noop, me]) {
        expect(res.status).toBe(200);
        for (const f of bad) expect(res.body.data.user).not.toHaveProperty(f);
        expect(res.body.data.user).toMatchObject({ id: a.id, email: a.user.email });
      }
      expect(JSON.stringify(upd.body)).not.toContain('secret-push-token');
      expect(upd.body.data.user.full_name).toBe('Ada Lovelace');
    });

    it('a body naming forbidden columns changes none of them', async () => {
      const a = await actor();
      const res = await a.as('patch', '/v1/auth/profile').send({
        full_name: 'Ada', id: crypto.randomUUID(), email: 'x@y.z', auth_provider: 'google', push_token: 'stolen-token-123', deleted_at: new Date().toISOString(),
      });
      expect(res.status).toBe(200);
      const row = await dbRow(a.id);
      expect(row).toMatchObject({ id: a.id, email: a.user.email, auth_provider: 'email', push_token: 'secret-push-token-abcdef', deleted_at: null });
    });

    it('bio: whitespace-only clears it, 500 is accepted, 501 is rejected with a field-level message', async () => {
      const a = await actor();
      expect((await a.as('patch', '/v1/auth/profile').send({ bio: '   ' })).body.data.user.bio).toBe('');
      expect((await a.as('patch', '/v1/auth/profile').send({ bio: 'x'.repeat(500) })).status).toBe(200);
      const res = await a.as('patch', '/v1/auth/profile').send({ bio: 'x'.repeat(501) });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ field: 'bio', message: 'Bio must be 500 characters or fewer' });
      expect((await dbRow(a.id)).bio).toHaveLength(500);
    });

    it('country is stored as an ISO code whatever form is sent; empty and unknown are rejected', async () => {
      const a = await actor({ country_of_residence: 'Nigeria' });
      expect((await a.as('patch', '/v1/auth/profile').send({ country_of_residence: 'Ghana' })).body.data.user.country_of_residence).toBe('GH');
      expect((await a.as('patch', '/v1/auth/profile').send({ country_of_residence: 'ke' })).body.data.user.country_of_residence).toBe('KE');
      for (const bad of ['', 'Narnia']) {
        const res = await a.as('patch', '/v1/auth/profile').send({ country_of_residence: bad });
        expect(res.status).toBe(400);
        expect(res.body.error.field).toBe('country_of_residence');
      }
      expect((await dbRow(a.id)).country_of_residence).toBe('KE');
    });

    it('a legacy stored country name is untouched by saving other fields', async () => {
      const a = await actor({ country_of_residence: 'Nigeria', timezone: 'UTC' });
      await a.as('patch', '/v1/auth/profile').send({ full_name: 'New Name' }).expect(200);
      expect(await dbRow(a.id)).toMatchObject({ country_of_residence: 'Nigeria', timezone: 'UTC' });
    });

    it('timezone: accepts UTC and IANA zones, rejects the rest, never rewrites a valid one', async () => {
      const a = await actor();
      expect((await a.as('patch', '/v1/auth/profile').send({ timezone: 'Pacific/Auckland' })).body.data.user.timezone).toBe('Pacific/Auckland');
      expect((await a.as('patch', '/v1/auth/profile').send({ timezone: 'UTC' })).body.data.user.timezone).toBe('UTC');
      for (const tz of ['Mars/Olympus', '', '+01:00']) {
        const res = await a.as('patch', '/v1/auth/profile').send({ timezone: tz });
        expect(res.status).toBe(400);
        expect(res.body.error.field).toBe('timezone');
      }
      expect((await dbRow(a.id)).timezone).toBe('UTC');
    });

    it('name rules: 2–100 characters, trimmed', async () => {
      const a = await actor();
      expect((await a.as('patch', '/v1/auth/profile').send({ full_name: 'A' })).status).toBe(400);
      expect((await a.as('patch', '/v1/auth/profile').send({ full_name: 'x'.repeat(101) })).status).toBe(400);
      expect((await a.as('patch', '/v1/auth/profile').send({ full_name: '  Chidi Okafor  ' })).body.data.user.full_name).toBe('Chidi Okafor');
    });

    it('malformed JSON is a 400, not a 500', async () => {
      const a = await actor();
      const res = await a.as('patch', '/v1/auth/profile').set('Content-Type', 'application/json').send('{"bio": ');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  // ── Contacts ────────────────────────────────────────────────────
  describe('POST /contacts validation (PROF-02)', () => {
    it('creates a valid contact (201) and trims the value', async () => {
      const a = await actor();
      const res = await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: '  8012345678 ', label: 'Home', country_code: '+234' });
      expect(res.status).toBe(201);
      expect(res.body.data.contact).toMatchObject({ type: 'phone', value: '8012345678', label: 'Home', country_code: '+234', is_primary: false });
    });

    it.each([
      ['an unsupported type', { type: 'myspace', value: 'x' }],
      ['a missing type', { value: 'x' }],
      ['an empty value', { type: 'phone', value: '' }],
      ['a whitespace-only value', { type: 'phone', value: '    ' }],
      ['a 100,000-character value', { type: 'phone', value: 'x'.repeat(100000) }],
      ['a NUL character', { type: 'phone', value: 'a\u0000b' }],
      ['a non-boolean is_primary', { type: 'phone', value: 'x', is_primary: 'yes' }],
      ['an empty body', {}],
    ])('rejects %s with a 400 and stores nothing', async (_l, body) => {
      const a = await actor();
      const res = await a.as('post', '/v1/auth/contacts').send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(await contactRows(a.id)).toHaveLength(0);
    });

    it('accepts exactly 200 characters', async () => {
      const a = await actor();
      expect((await a.as('post', '/v1/auth/contacts').send({ type: 'custom', value: 'x'.repeat(200) })).status).toBe(201);
    });
  });

  describe('bulk PATCH /contacts (PROF-03, PROF-04)', () => {
    const phone = (value, is_primary = false) => ({ type: 'phone', value, is_primary });

    it('two primaries of one type → 400, nothing changes', async () => {
      const a = await actor();
      await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'keep', is_primary: true }).expect(201);
      const res = await a.as('patch', '/v1/auth/contacts').send({ contacts: [phone('1', true), phone('2', true)] });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('Only one primary contact is allowed per type');
      expect((await contactRows(a.id)).map((r) => r.value)).toEqual(['keep']);
    });

    it('a duplicate type+value → 400 (was 500), nothing changes', async () => {
      const a = await actor();
      await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'keep' }).expect(201);
      const res = await a.as('patch', '/v1/auth/contacts').send({ contacts: [phone('1'), phone('1')] });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('The same contact is listed twice');
      expect((await contactRows(a.id)).map((r) => r.value)).toEqual(['keep']);
    });

    it('one primary per type in the same request is saved', async () => {
      const a = await actor();
      const res = await a.as('patch', '/v1/auth/contacts').send({
        contacts: [phone('1', true), phone('2'), { type: 'whatsapp', value: '1', is_primary: true }],
      });
      expect(res.status).toBe(200);
      const rows = await contactRows(a.id);
      expect(rows).toHaveLength(3);
      expect(primaryCount(rows, 'phone')).toBe(1);
      expect(primaryCount(rows, 'whatsapp')).toBe(1);
    });

    it('an invalid entry anywhere refuses the whole request', async () => {
      const a = await actor();
      const res = await a.as('patch', '/v1/auth/contacts').send({ contacts: [phone('1'), { type: 'myspace', value: 'x' }] });
      expect(res.status).toBe(400);
      expect(await contactRows(a.id)).toHaveLength(0);
    });
  });

  describe('concurrent "make primary" over HTTP (PROF-08)', () => {
    it.each([2, 10])('%i simultaneous POSTs leave exactly one primary (5 runs, via PostgREST)', async (n) => {
      for (let run = 0; run < 5; run += 1) {
        const a = await actor();
        const results = await Promise.all(Array.from({ length: n }, (_, i) =>
          a.as('post', '/v1/auth/contacts').send({ type: 'linkedin', value: `v${i}`, is_primary: true })));
        results.forEach((r) => expect(r.status).toBe(201));
        const rows = await contactRows(a.id);
        expect(rows).toHaveLength(n);
        expect(primaryCount(rows, 'linkedin')).toBe(1);
      }
    }, 60000);
  });

  describe('PATCH /contacts/:id — edit in place (PROF-09)', () => {
    it('updates the original record; no duplicate; same id; persists', async () => {
      const a = await actor();
      const { body: { data: { contact } } } = await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: '8012345678', label: 'Home' });
      const res = await a.as('patch', `/v1/auth/contacts/${contact.id}`).send({ value: '8099999999' });
      expect(res.status).toBe(200);
      expect(res.body.data.contact).toMatchObject({ id: contact.id, value: '8099999999', label: 'Home' });
      const rows = await contactRows(a.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: contact.id, value: '8099999999' });
      expect((await a.as('get', '/v1/auth/contacts')).body.data.contacts.map((c) => c.value)).toEqual(['8099999999']);
    });

    it('editing a primary keeps it primary; editing a non-primary does not make it primary', async () => {
      const a = await actor();
      const p = (await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'p', is_primary: true })).body.data.contact;
      const n = (await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'n' })).body.data.contact;
      await a.as('patch', `/v1/auth/contacts/${p.id}`).send({ value: 'p2' }).expect(200);
      await a.as('patch', `/v1/auth/contacts/${n.id}`).send({ value: 'n2' }).expect(200);
      const rows = await contactRows(a.id);
      expect(rows.find((r) => r.id === p.id)).toMatchObject({ value: 'p2', is_primary: true });
      expect(rows.find((r) => r.id === n.id)).toMatchObject({ value: 'n2', is_primary: false });
    });

    it('setting another contact primary demotes the previous one', async () => {
      const a = await actor();
      const p = (await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'p', is_primary: true })).body.data.contact;
      const n = (await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'n' })).body.data.contact;
      await a.as('patch', `/v1/auth/contacts/${n.id}`).send({ is_primary: true }).expect(200);
      const rows = await contactRows(a.id);
      expect(rows.find((r) => r.id === p.id).is_primary).toBe(false);
      expect(primaryCount(rows, 'phone')).toBe(1);
    });

    it('changing to a value the user already has → 409 with a readable message, nothing changes', async () => {
      const a = await actor();
      await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'taken' });
      const mine = (await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'mine' })).body.data.contact;
      const res = await a.as('patch', `/v1/auth/contacts/${mine.id}`).send({ value: 'taken' });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toBe('You already have this contact.');
      expect(JSON.stringify(res.body)).not.toMatch(/user_contacts|constraint/);
      expect((await contactRows(a.id)).map((r) => r.value).sort()).toEqual(['mine', 'taken']);
    });

    it('another user\'s contact → 404 and the contact is unchanged (ownership isolation)', async () => {
      const [a, b] = [await actor(), await actor()];
      const theirs = (await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'secret', is_primary: true })).body.data.contact;
      expect((await b.as('patch', `/v1/auth/contacts/${theirs.id}`).send({ value: 'hijacked', is_primary: false })).status).toBe(404);
      expect((await b.as('delete', `/v1/auth/contacts/${theirs.id}`)).status).toBe(404);
      expect((await b.as('get', '/v1/auth/contacts')).body.data.contacts).toEqual([]);
      expect(await contactRows(a.id)).toEqual([expect.objectContaining({ id: theirs.id, value: 'secret', is_primary: true })]);
    });

    it.each([
      ['a bad type', { type: 'myspace' }],
      ['a blank value', { value: '  ' }],
      ['an over-long value', { value: 'x'.repeat(201) }],
      ['a non-boolean is_primary', { is_primary: 'true' }],
      ['an empty body', {}],
    ])('%s → 400 and the contact is unchanged', async (_l, body) => {
      const a = await actor();
      const c = (await a.as('post', '/v1/auth/contacts').send({ type: 'phone', value: 'v' })).body.data.contact;
      const res = await a.as('patch', `/v1/auth/contacts/${c.id}`).send(body);
      expect(res.status).toBe(400);
      expect((await contactRows(a.id))[0]).toMatchObject({ value: 'v', type: 'phone' });
    });

    it('a malformed id → 400, an unknown id → 404, no token → 401', async () => {
      const a = await actor();
      expect((await a.as('patch', '/v1/auth/contacts/not-a-uuid').send({ value: 'x' })).status).toBe(400);
      expect((await a.as('patch', `/v1/auth/contacts/${crypto.randomUUID()}`).send({ value: 'x' })).status).toBe(404);
      expect((await request(app).patch(`/v1/auth/contacts/${crypto.randomUUID()}`).send({ value: 'x' })).status).toBe(401);
    });
  });
});
