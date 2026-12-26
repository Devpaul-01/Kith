// tests/unit/validators/profile.validator.test.js
// PROF-02, 03, 04, 05: profile + contact request validation.
const {
  updateProfileSchema, contactSchema, createContactSchema, updateContactSchema, contactIdSchema, signupSchema, registerSchema,
} = require('../../../src/validators/auth.validator');
const { ZodError } = require('zod');

const UID = '9c1b1e2a-0000-4000-8000-000000000001';
const messageOf = (fn) => { try { fn(); } catch (e) { return e.errors?.[0]?.message; } return undefined; };

describe('updateProfileSchema — avatar_url (PROF-01, PROF-05)', () => {
  it('accepts a storage path in the avatar namespace', () => {
    const p = `users/${UID}/avatars/1721234567-abc123.jpg`;
    expect(updateProfileSchema.parse({ avatar_url: p }).avatar_url).toBe(p);
  });

  it.each([
    ['javascript: URL', 'javascript:alert(1)'],
    ['foreign https URL', 'https://evil.example/pixel.png'],
    ['data: URL', 'data:text/html;base64,PHNjcmlwdD4='],
    ['path traversal', `users/${UID}/avatars/../../other/x.png`],
    ['nested folder', `users/${UID}/avatars/a/b.png`],
    ['different bucket folder', `workspaces/${UID}/avatars/x.png`],
    ['other folder of the user', `users/${UID}/proofs/x.png`],
    ['leading slash', `/users/${UID}/avatars/x.png`],
    ['encoded traversal', `users/${UID}/avatars/%2e%2e%2fx.png`],
    ['whitespace', `users/${UID}/avatars/x y.png`],
    ['empty', ''],
    ['not a string', 42],
    ['over-long', `users/${UID}/avatars/${'a'.repeat(400)}.png`],
  ])('rejects %s', (_label, value) => {
    expect(() => updateProfileSchema.parse({ avatar_url: value })).toThrow(ZodError);
  });
});

describe('updateProfileSchema — bio, name, country, timezone (PROF-05, PROF-10, PROF-12)', () => {
  it('trims the bio and turns whitespace-only into an empty bio', () => {
    expect(updateProfileSchema.parse({ bio: '  hello  ' }).bio).toBe('hello');
    expect(updateProfileSchema.parse({ bio: '   \n ' }).bio).toBe('');
  });

  it('accepts exactly 500 characters and rejects 501 with a readable message', () => {
    expect(updateProfileSchema.parse({ bio: 'x'.repeat(500) }).bio).toHaveLength(500);
    expect(messageOf(() => updateProfileSchema.parse({ bio: 'x'.repeat(501) }))).toBe('Bio must be 500 characters or fewer');
  });

  it('keeps a multi-line, non-latin bio', () => {
    const bio = 'Ẹ n lẹ́\n你好 👋';
    expect(updateProfileSchema.parse({ bio }).bio).toBe(bio);
  });

  it('rejects a one-character or whitespace name', () => {
    expect(() => updateProfileSchema.parse({ full_name: 'A' })).toThrow(ZodError);
    expect(() => updateProfileSchema.parse({ full_name: '   ' })).toThrow(ZodError);
    expect(updateProfileSchema.parse({ full_name: '  Ada Lovelace ' }).full_name).toBe('Ada Lovelace');
  });

  it.each([['NG', 'NG'], ['ng', 'NG'], ['Nigeria', 'NG'], ['United States', 'US']])('country %j is stored as %s', (input, code) => {
    expect(updateProfileSchema.parse({ country_of_residence: input }).country_of_residence).toBe(code);
  });

  it.each([[''], ['   '], ['Narnia'], ['Other']])('rejects country %j', (input) => {
    expect(messageOf(() => updateProfileSchema.parse({ country_of_residence: input }))).toBe('Select a valid country');
  });

  it('accepts IANA timezones and rejects anything else', () => {
    expect(updateProfileSchema.parse({ timezone: 'UTC' }).timezone).toBe('UTC');
    expect(updateProfileSchema.parse({ timezone: 'Africa/Lagos' }).timezone).toBe('Africa/Lagos');
    for (const tz of ['', 'Mars/Olympus', '+01:00', 'WAT time']) {
      expect(() => updateProfileSchema.parse({ timezone: tz })).toThrow(ZodError);
    }
  });

  it('drops unknown fields so they can never reach the UPDATE', () => {
    const out = updateProfileSchema.parse({ full_name: 'Ada', id: 'x', auth_provider: 'google', push_token: 't', deleted_at: 'now' });
    expect(Object.keys(out)).toEqual(['full_name']);
  });
});

describe('signup/register keep working with older country text', () => {
  it('stores a recognised name as its ISO code and leaves other text alone', () => {
    const base = { email: 'a@b.co', password: 'Abcdefg1', full_name: 'Ada Lovelace' };
    expect(signupSchema.parse({ ...base, country_of_residence: 'Nigeria' }).country_of_residence).toBe('NG');
    expect(signupSchema.parse({ ...base, country_of_residence: 'Other' }).country_of_residence).toBe('Other');
    expect(registerSchema.parse({ country_of_residence: 'United Kingdom' }).country_of_residence).toBe('GB');
  });
});

describe('createContactSchema (PROF-02)', () => {
  const ok = { type: 'phone', value: '8012345678' };

  it('accepts a valid contact and defaults is_primary to false', () => {
    expect(createContactSchema.parse(ok)).toEqual({ ...ok, is_primary: false });
  });

  it('trims the value and label', () => {
    const c = createContactSchema.parse({ ...ok, value: '  801  ', label: ' Home ' });
    expect(c.value).toBe('801');
    expect(c.label).toBe('Home');
  });

  it.each([
    ['unsupported type', { type: 'myspace' }, 'Unsupported contact type'],
    ['missing type', { type: undefined }, undefined],
    ['empty value', { value: '' }, 'Contact value is required'],
    ['whitespace-only value', { value: '    ' }, 'Contact value is required'],
    ['201-character value', { value: 'x'.repeat(201) }, 'Contact value must be 200 characters or fewer'],
    ['100,000-character value', { value: 'x'.repeat(100000) }, 'Contact value must be 200 characters or fewer'],
    ['non-boolean is_primary (string)', { is_primary: 'false' }, undefined],
    ['non-boolean is_primary (number)', { is_primary: 1 }, undefined],
    ['NUL character', { value: 'ab\u0000cd' }, 'Contains an invalid character'],
    ['label too long', { label: 'l'.repeat(81) }, 'Label must be 80 characters or fewer'],
    ['country code too long', { country_code: '+'.repeat(11) }, undefined],
    ['value is a number', { value: 8012345678 }, undefined],
  ])('rejects %s', (_label, patch, message) => {
    const body = { ...ok, ...patch };
    expect(() => createContactSchema.parse(body)).toThrow(ZodError);
    if (message) expect(messageOf(() => createContactSchema.parse(body))).toBe(message);
  });

  it('accepts exactly 200 characters', () => {
    expect(createContactSchema.parse({ ...ok, value: 'x'.repeat(200) }).value).toHaveLength(200);
  });

  it('rejects an empty or non-object body', () => {
    expect(() => createContactSchema.parse({})).toThrow(ZodError);
    expect(() => createContactSchema.parse(undefined)).toThrow(ZodError);
    expect(() => createContactSchema.parse('phone')).toThrow(ZodError);
  });
});

describe('updateContactSchema (PROF-09)', () => {
  it('accepts any subset and does not invent is_primary', () => {
    expect(updateContactSchema.parse({ value: '8099999999' })).toEqual({ value: '8099999999' });
    expect(updateContactSchema.parse({ is_primary: true })).toEqual({ is_primary: true });
    expect(updateContactSchema.parse({ label: null })).toEqual({ label: null });
  });

  it('rejects an empty update, a bad type and a blank value', () => {
    expect(() => updateContactSchema.parse({})).toThrow(ZodError);
    expect(() => updateContactSchema.parse({ type: 'myspace' })).toThrow(ZodError);
    expect(() => updateContactSchema.parse({ value: '  ' })).toThrow(ZodError);
    expect(() => updateContactSchema.parse({ is_primary: 'yes' })).toThrow(ZodError);
  });

  it('contact ids must be UUIDs', () => {
    expect(contactIdSchema.parse(UID)).toBe(UID);
    expect(() => contactIdSchema.parse('1; drop table user_contacts')).toThrow(ZodError);
  });
});

describe('contactSchema — bulk (PROF-03, PROF-04)', () => {
  const phone = (value, is_primary = false) => ({ type: 'phone', value, is_primary });

  it('accepts one primary per type', () => {
    expect(() => contactSchema.parse({
      contacts: [phone('1', true), phone('2'), { type: 'whatsapp', value: '1', is_primary: true }],
    })).not.toThrow();
  });

  it('rejects two primaries of the same type, naming the offending entry', () => {
    const err = (() => { try { contactSchema.parse({ contacts: [phone('1', true), phone('2', true)] }); } catch (e) { return e; } })();
    expect(err).toBeInstanceOf(ZodError);
    expect(err.errors[0].message).toBe('Only one primary contact is allowed per type');
    expect(err.errors[0].path).toEqual(['contacts', 1, 'is_primary']);
  });

  it('rejects a repeated type+value, including after trimming', () => {
    const err = (() => { try { contactSchema.parse({ contacts: [phone('1'), phone(' 1 ')] }); } catch (e) { return e; } })();
    expect(err.errors[0].message).toBe('The same contact is listed twice');
  });

  it('allows the same value under different types', () => {
    expect(() => contactSchema.parse({ contacts: [phone('1'), { type: 'whatsapp', value: '1' }] })).not.toThrow();
  });

  it('validates every entry like POST does, and bounds the list', () => {
    expect(() => contactSchema.parse({ contacts: [{ type: 'myspace', value: 'x' }] })).toThrow(ZodError);
    expect(() => contactSchema.parse({ contacts: [] })).toThrow(ZodError);
    const many = Array.from({ length: 101 }, (_, i) => phone(String(i)));
    expect(() => contactSchema.parse({ contacts: many })).toThrow(ZodError);
  });
});
