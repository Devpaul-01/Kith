// tests/integration/db/profile-contacts.db.test.js
//
// REAL PostgreSQL, no mocks: talks to the test database directly with `pg` so each
// call below runs on its own connection (which is what makes the concurrency
// tests genuinely concurrent). Covers PROF-03 / 08 / 09 and migration 002.
//
// Needs TEST_DATABASE_URL (see .github/workflows/test.yml). Uses fresh users per test
// and temporary databases for the migration test; never touches existing rows.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const URL_ = process.env.TEST_DATABASE_URL || 'postgres://postgres:test@localhost:54322/kith_test';
const REPO = path.resolve(__dirname, '../../../..');
const pool = new Pool({ connectionString: URL_, max: 12 });

const userIds = [];
async function newUser() {
  const id = crypto.randomUUID();
  await pool.query('INSERT INTO public.users (id, email) VALUES ($1, $2)', [id, `db-${id}@example.test`]);
  userIds.push(id);
  return id;
}
const upsert = (uid, type, value, primary, label = null, cc = null) =>
  pool.query('SELECT public.upsert_primary_contact($1,$2,$3,$4,$5,$6) AS c', [uid, type, value, label, cc, primary]);
const update = (uid, cid, changes) =>
  pool.query('SELECT public.update_user_contact($1,$2,$3::jsonb) AS c', [uid, cid, JSON.stringify(changes)]);
const replace = (uid, types, contacts) =>
  pool.query('SELECT public.replace_user_contacts_atomic($1,$2,$3::jsonb) AS c', [uid, types, JSON.stringify(contacts)]);
const rows = async (uid) => (await pool.query('SELECT * FROM public.user_contacts WHERE user_id=$1 ORDER BY created_at, value', [uid])).rows;
const primaries = async (uid) => (await pool.query(
  'SELECT type, count(*)::int AS n FROM public.user_contacts WHERE user_id=$1 AND is_primary GROUP BY type', [uid])).rows;
const expectOnePrimaryPerType = async (uid) => {
  for (const { type, n } of await primaries(uid)) expect({ type, n }).toEqual({ type, n: 1 });
};
const errorOf = (p) => p.then(() => null, (e) => e);

afterAll(async () => {
  if (userIds.length) await pool.query('DELETE FROM public.users WHERE id = ANY($1)', [userIds]);
  await pool.end();
});

describe('schema: partial unique index (PROF-03)', () => {
  it('exists and is a partial unique index on (user_id, type) WHERE is_primary', async () => {
    const { rows: [r] } = await pool.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'uq_user_contacts_one_primary'");
    expect(r.indexdef).toMatch(/UNIQUE INDEX .*\(user_id, type\) WHERE is_primary/);
  });

  it('rejects a second primary of the same type written directly', async () => {
    const u = await newUser();
    await pool.query("INSERT INTO public.user_contacts (user_id,type,value,is_primary) VALUES ($1,'phone','1',true)", [u]);
    const err = await errorOf(pool.query("INSERT INTO public.user_contacts (user_id,type,value,is_primary) VALUES ($1,'phone','2',true)", [u]));
    expect(err.code).toBe('23505');
    expect(err.constraint).toBe('uq_user_contacts_one_primary');
  });

  it('allows one primary per type, many non-primary, and the same primary for different users', async () => {
    const [a, b] = [await newUser(), await newUser()];
    await upsert(a, 'phone', '1', true); await upsert(a, 'whatsapp', '1', true); await upsert(a, 'email_secondary', 'x@y.z', true);
    await upsert(a, 'phone', '2', false); await upsert(a, 'phone', '3', false);
    await upsert(b, 'phone', '1', true);
    expect((await primaries(a)).length).toBe(3);
    expect((await primaries(b)).length).toBe(1);
  });
});

describe('upsert_primary_contact — sequential behaviour', () => {
  it('making another contact primary demotes the previous one', async () => {
    const u = await newUser();
    await upsert(u, 'phone', '1', true);
    await upsert(u, 'phone', '2', true);
    const r = await rows(u);
    expect(r.find((c) => c.value === '1').is_primary).toBe(false);
    expect(r.find((c) => c.value === '2').is_primary).toBe(true);
  });

  it('a new primary on an empty type, and a repeat of the same contact, are fine', async () => {
    const u = await newUser();
    await upsert(u, 'linkedin', 'a', true);
    await upsert(u, 'linkedin', 'a', true);
    expect(await rows(u)).toHaveLength(1);
    await expectOnePrimaryPerType(u);
  });

  it('keeps SQLSTATE for a bad type (check violation), not a generic exception', async () => {
    const u = await newUser();
    const err = await errorOf(upsert(u, 'myspace', 'x', false));
    expect(err.code).toBe('23514');
  });
});

describe('concurrency: one primary per type (PROF-08)', () => {
  const RUNS = 20;

  it.each([2, 10])('%i simultaneous "make primary" saves, same type, no existing primary — 20 runs', async (n) => {
    for (let run = 0; run < RUNS; run += 1) {
      const u = await newUser();
      await Promise.all(Array.from({ length: n }, (_, i) => upsert(u, 'linkedin', `v${i}`, true)));
      expect((await primaries(u))).toEqual([{ type: 'linkedin', n: 1 }]);
      expect(await rows(u)).toHaveLength(n); // nothing lost
    }
  }, 120000);

  it('10 simultaneous saves when a primary already exists — 20 runs', async () => {
    for (let run = 0; run < RUNS; run += 1) {
      const u = await newUser();
      await upsert(u, 'phone', 'existing', true);
      await Promise.all(Array.from({ length: 10 }, (_, i) => upsert(u, 'phone', `v${i}`, true)));
      expect(await primaries(u)).toEqual([{ type: 'phone', n: 1 }]);
      expect(await rows(u)).toHaveLength(11);
    }
  }, 120000);

  it('simultaneous saves of different types each keep their own primary — 20 runs', async () => {
    const types = ['phone', 'whatsapp', 'telegram', 'linkedin', 'custom'];
    for (let run = 0; run < RUNS; run += 1) {
      const u = await newUser();
      await Promise.all(types.flatMap((t) => [0, 1, 2].map((i) => upsert(u, t, `${t}${i}`, true))));
      const p = await primaries(u);
      expect(p.map((x) => x.type).sort()).toEqual([...types].sort());
      p.forEach((x) => expect(x.n).toBe(1));
    }
  }, 120000);

  it('the same contact saved 10 times at once yields one row', async () => {
    const u = await newUser();
    await Promise.all(Array.from({ length: 10 }, () => upsert(u, 'phone', 'same', true)));
    expect(await rows(u)).toHaveLength(1);
    await expectOnePrimaryPerType(u);
  });

  it('a mix of upsert, edit-in-place, bulk replace and delete never breaks the invariant — 20 runs', async () => {
    for (let run = 0; run < RUNS; run += 1) {
      const u = await newUser();
      const { rows: [{ c: a }] } = await upsert(u, 'phone', 'a', true);
      const { rows: [{ c: b }] } = await upsert(u, 'phone', 'b', false);
      const ops = [
        upsert(u, 'phone', 'c', true),
        update(u, b.id, { is_primary: true }),
        update(u, a.id, { value: 'a2', is_primary: true }),
        replace(u, ['whatsapp'], [{ type: 'whatsapp', value: 'w1', is_primary: true }]),
        upsert(u, 'phone', 'd', true),
        pool.query('DELETE FROM public.user_contacts WHERE id = $1', [b.id]),
      ];
      const results = await Promise.allSettled(ops);
      // Serialised, so nothing should fail except a legitimate conflict.
      results.forEach((r) => { if (r.status === 'rejected') expect(r.reason.code).toBe('23505'); });
      for (const { n } of await primaries(u)) expect(n).toBe(1);
    }
  }, 120000);

  it('the index alone is a safe backstop: the OLD unlocked demote-then-insert can no longer leave two primaries', async () => {
    // Re-creates the pre-fix logic on separate connections (no advisory lock).
    const legacyUpsert = async (u, value) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query("UPDATE public.user_contacts SET is_primary=false WHERE user_id=$1 AND type='linkedin' AND value<>$2", [u, value]);
        await c.query("INSERT INTO public.user_contacts (user_id,type,value,is_primary) VALUES ($1,'linkedin',$2,true)", [u, value]);
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    };
    let violations = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const u = await newUser();
      const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => legacyUpsert(u, `v${i}`)));
      results.forEach((r) => { if (r.status === 'rejected') { expect(r.reason.code).toBe('23505'); violations += 1; } });
      for (const { n } of await primaries(u)) expect(n).toBeLessThanOrEqual(1);
    }
    expect(violations).toBeGreaterThanOrEqual(0); // informational: the index turned races into errors
  }, 120000);
});

describe('replace_user_contacts_atomic (PROF-03, PROF-04)', () => {
  it('replaces only the listed types', async () => {
    const u = await newUser();
    await upsert(u, 'phone', 'old', true); await upsert(u, 'whatsapp', 'keep', true);
    await replace(u, ['phone'], [{ type: 'phone', value: 'new', is_primary: true }]);
    expect((await rows(u)).map((r) => r.value).sort()).toEqual(['keep', 'new']);
  });

  it('two primaries of one type are refused by the database, and the old contacts survive (rollback)', async () => {
    const u = await newUser();
    await upsert(u, 'phone', 'old1', true); await upsert(u, 'phone', 'old2', false);
    const err = await errorOf(replace(u, ['phone'], [
      { type: 'phone', value: 'n1', is_primary: true }, { type: 'phone', value: 'n2', is_primary: true },
    ]));
    expect(err.code).toBe('23505');
    expect((await rows(u)).map((r) => r.value).sort()).toEqual(['old1', 'old2']);
  });

  it('a duplicate type+value in one call is refused with 23505 and rolls back', async () => {
    const u = await newUser();
    await upsert(u, 'phone', 'old', true);
    const err = await errorOf(replace(u, ['phone'], [{ type: 'phone', value: 'x' }, { type: 'phone', value: 'x' }]));
    expect(err.code).toBe('23505');
    expect((await rows(u)).map((r) => r.value)).toEqual(['old']);
  });

  it('never touches another user\'s contacts', async () => {
    const [a, b] = [await newUser(), await newUser()];
    await upsert(b, 'phone', 'b1', true);
    await replace(a, ['phone'], [{ type: 'phone', value: 'a1', is_primary: true }]);
    expect((await rows(b)).map((r) => r.value)).toEqual(['b1']);
  });
});

describe('update_user_contact — edit in place (PROF-09)', () => {
  it('changes the value of the SAME row and leaves no duplicate', async () => {
    const u = await newUser();
    const { rows: [{ c }] } = await upsert(u, 'phone', '8012345678', false, 'Home', '+234');
    const { rows: [{ c: edited }] } = await update(u, c.id, { value: '8099999999' });
    expect(edited.id).toBe(c.id);
    expect(edited.value).toBe('8099999999');
    expect(edited.label).toBe('Home');
    expect(edited.country_code).toBe('+234');
    expect((await rows(u)).map((r) => r.value)).toEqual(['8099999999']);
  });

  it('returns NULL for another user\'s contact and changes nothing', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const { rows: [{ c }] } = await upsert(a, 'phone', 'mine', true);
    const { rows: [{ c: res }] } = await update(b, c.id, { value: 'hijacked', is_primary: false });
    expect(res).toBeNull();
    const [row] = await rows(a);
    expect(row).toMatchObject({ value: 'mine', is_primary: true });
  });

  it('returns NULL for an id that does not exist', async () => {
    const u = await newUser();
    expect((await update(u, crypto.randomUUID(), { value: 'x' })).rows[0].c).toBeNull();
  });

  it('refuses a value the user already has (23505) and rolls back everything, including the demotion', async () => {
    const u = await newUser();
    await upsert(u, 'phone', 'primary', true);
    const { rows: [{ c: other }] } = await upsert(u, 'phone', 'other', false);
    await upsert(u, 'phone', 'taken', false);
    const err = await errorOf(update(u, other.id, { value: 'taken', is_primary: true }));
    expect(err.code).toBe('23505');
    const r = await rows(u);
    expect(r.find((x) => x.value === 'primary').is_primary).toBe(true); // not demoted
    expect(r.find((x) => x.id === other.id)).toMatchObject({ value: 'other', is_primary: false });
  });

  it('promoting a contact demotes the previous primary of that type only', async () => {
    const u = await newUser();
    await upsert(u, 'phone', 'p1', true); await upsert(u, 'whatsapp', 'w1', true);
    const { rows: [{ c }] } = await upsert(u, 'phone', 'p2', false);
    await update(u, c.id, { is_primary: true });
    const r = await rows(u);
    expect(r.filter((x) => x.is_primary).map((x) => x.value).sort()).toEqual(['p2', 'w1']);
  });

  it('editing a primary contact keeps it primary; omitting is_primary keeps the current value', async () => {
    const u = await newUser();
    const { rows: [{ c }] } = await upsert(u, 'phone', 'p1', true);
    await update(u, c.id, { label: 'Work' });
    expect((await rows(u))[0]).toMatchObject({ value: 'p1', is_primary: true, label: 'Work' });
  });

  it('moving a primary contact to a type that has a primary demotes that one', async () => {
    const u = await newUser();
    await upsert(u, 'whatsapp', 'w', true);
    const { rows: [{ c }] } = await upsert(u, 'phone', 'p', true);
    await update(u, c.id, { type: 'whatsapp' });
    const r = await rows(u);
    expect(r.find((x) => x.id === c.id)).toMatchObject({ type: 'whatsapp', is_primary: true });
    expect(r.find((x) => x.value === 'w').is_primary).toBe(false);
  });

  it('clears a label with an empty string and resets verification when the value changes', async () => {
    const u = await newUser();
    const { rows: [{ c }] } = await upsert(u, 'phone', 'v', false, 'L');
    await pool.query('UPDATE public.user_contacts SET is_verified=true, verified_at=now() WHERE id=$1', [c.id]);
    await update(u, c.id, { label: '' });
    let row = (await rows(u))[0];
    expect(row.label).toBeNull();
    expect(row.is_verified).toBe(true); // label change keeps verification
    await update(u, c.id, { value: 'v2' });
    row = (await rows(u))[0];
    expect(row).toMatchObject({ is_verified: false, verified_at: null });
  });

  it('concurrent edits of different contacts to primary leave exactly one — 20 runs', async () => {
    for (let run = 0; run < 20; run += 1) {
      const u = await newUser();
      const ids = [];
      for (let i = 0; i < 6; i += 1) ids.push((await upsert(u, 'phone', `p${i}`, false)).rows[0].c.id);
      await Promise.all(ids.map((id) => update(u, id, { is_primary: true })));
      expect(await primaries(u)).toEqual([{ type: 'phone', n: 1 }]);
    }
  }, 120000);
});

describe('migration 002 (PROF-03) on a database that already holds bad data', () => {
  const admin = new Pool({ connectionString: URL_.replace(/\/[^/]+$/, '/postgres'), max: 1 });
  const names = [];
  const connect = async (name) => new Pool({ connectionString: URL_.replace(/\/[^/]+$/, `/${name}`), max: 1 });
  const makeDb = async () => {
    const name = `kith_mig_${crypto.randomBytes(4).toString('hex')}`;
    names.push(name);
    await admin.query(`CREATE DATABASE ${name}`);
    const db = await connect(name);
    await db.query(fs.readFileSync(path.join(REPO, 'migrations/001_schema.sql'), 'utf8'));
    return db;
  };
  const migration = fs.readFileSync(path.join(REPO, 'migrations/002_profile_contacts.sql'), 'utf8');
  afterAll(async () => {
    for (const n of names) await admin.query(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`);
    await admin.end();
  });

  async function legacyState(db) {
    // What an installation looked like before the fix.
    await db.query('DROP INDEX public.uq_user_contacts_one_primary');
    await db.query('DROP FUNCTION public.update_user_contact(uuid, uuid, jsonb)');
    const u = crypto.randomUUID();
    await db.query('INSERT INTO public.users (id,email) VALUES ($1,$2)', [u, 'm@example.test']);
    const ins = (type, value, primary, at) => db.query(
      'INSERT INTO public.user_contacts (user_id,type,value,is_primary,created_at) VALUES ($1,$2,$3,$4,$5)', [u, type, value, primary, at]);
    await ins('phone', 'oldest', true, '2026-01-01');
    await ins('phone', 'middle', true, '2026-02-01');
    await ins('phone', 'newest', true, '2026-03-01');
    await ins('phone', 'plain', false, '2026-04-01');
    await ins('whatsapp', 'solo', true, '2026-01-01');
    return u;
  }

  it('keeps every row, keeps the newest primary per type, adds the index, and can run twice', async () => {
    const db = await makeDb();
    const u = await legacyState(db);

    await db.query(migration);
    let { rows: all } = await db.query('SELECT value, type, is_primary FROM public.user_contacts WHERE user_id=$1 ORDER BY value', [u]);
    expect(all.map((r) => r.value)).toEqual(['middle', 'newest', 'oldest', 'plain', 'solo']); // nothing deleted
    expect(all.filter((r) => r.is_primary).map((r) => r.value).sort()).toEqual(['newest', 'solo']);
    const { rows: [{ n }] } = await db.query("SELECT count(*)::int n FROM pg_indexes WHERE indexname='uq_user_contacts_one_primary'");
    expect(n).toBe(1);

    await db.query(migration); // idempotent
    ({ rows: all } = await db.query('SELECT value FROM public.user_contacts WHERE user_id=$1', [u]));
    expect(all).toHaveLength(5);
    await db.end();
  }, 60000);

  it('leaves the database with exactly the functions a fresh 001 install has', async () => {
    const fresh = await makeDb();
    const migrated = await makeDb();
    await legacyState(migrated);
    await migrated.query(migration);
    const defs = async (db) => (await db.query(
      `SELECT proname, pg_get_functiondef(oid) AS def FROM pg_proc
       WHERE proname IN ('upsert_primary_contact','replace_user_contacts_atomic','update_user_contact') ORDER BY proname`)).rows;
    expect(await defs(migrated)).toEqual(await defs(fresh));
    const idx = async (db) => (await db.query("SELECT indexdef FROM pg_indexes WHERE indexname='uq_user_contacts_one_primary'")).rows;
    expect(await idx(migrated)).toEqual(await idx(fresh));
    await fresh.end(); await migrated.end();
  }, 60000);
});
