// tests/unit/services/storage.avatar.test.js
// PROF-01 / PROF-06: avatar path ownership, verification, URL resolution, cleanup.
const mockBucket = require('../../helpers/fakeStorage').createFakeBucket();
jest.mock('../../../src/config/supabase', () => ({
  supabase: { storage: { from: () => mockBucket.from() } },
  supabaseAdmin: {},
}));
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { PNG, JPEG, HTML } = require('../../helpers/fakeStorage');
const {
  isOwnAvatarPath, resolveAvatarUrl, verifyAvatarUpload, removeStaleAvatars,
} = require('../../../src/services/storage.service');
const { ValidationError } = require('../../../src/utils/errors');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const path = (user, name) => `users/${user}/avatars/${name}`;
const hoursAgo = (h) => Date.now() - h * 3600 * 1000;

beforeEach(() => {
  mockBucket.paths().forEach((p) => mockBucket.from().remove([p]));
  mockBucket.heal();
  mockBucket.calls.remove.length = 0;
});

describe('isOwnAvatarPath', () => {
  it('accepts only the caller\'s avatar folder', () => {
    expect(isOwnAvatarPath(A, path(A, '1-abc.png'))).toBe(true);
    expect(isOwnAvatarPath(A, path(B, '1-abc.png'))).toBe(false);
    expect(isOwnAvatarPath(A, `users/${A}/proofs/1.png`)).toBe(false);
    expect(isOwnAvatarPath(A, `users/${A}/avatars/../x.png`)).toBe(false);
    expect(isOwnAvatarPath(A, `users/${A}/avatars/`)).toBe(false);
    expect(isOwnAvatarPath(A, null)).toBe(false);
  });
});

describe('resolveAvatarUrl (PROF-06)', () => {
  it('returns null for nothing stored', async () => {
    expect(await resolveAvatarUrl(A, null)).toBeNull();
    expect(await resolveAvatarUrl(A, '')).toBeNull();
  });

  it('passes an https URL (Google sign-in) through unchanged', async () => {
    expect(await resolveAvatarUrl(A, 'https://lh3.googleusercontent.com/a/x')).toBe('https://lh3.googleusercontent.com/a/x');
  });

  it('signs the caller\'s own stored path', async () => {
    const p = path(A, '1-abc.png');
    mockBucket.put(p);
    expect(await resolveAvatarUrl(A, p)).toBe(`https://storage.test/sign/${p}?ttl=86400`);
  });

  it('never signs another user\'s path', async () => {
    const p = path(B, '1-abc.png');
    mockBucket.put(p);
    expect(await resolveAvatarUrl(A, p)).toBeNull();
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', '//evil.example/x.png', 'users/../../etc/passwd'])('refuses to render legacy junk %j', async (v) => {
    expect(await resolveAvatarUrl(A, v)).toBeNull();
  });

  it('returns null, not an error, when the object is missing or storage is down', async () => {
    expect(await resolveAvatarUrl(A, path(A, '1-missing.png'))).toBeNull();
    mockBucket.put(path(A, '2-x.png'));
    mockBucket.failNext('createSignedUrl');
    expect(await resolveAvatarUrl(A, path(A, '2-x.png'))).toBeNull();
  });
});

describe('verifyAvatarUpload (PROF-01)', () => {
  it('accepts a real PNG and JPEG the caller uploaded', async () => {
    mockBucket.put(path(A, '1-a.png'), PNG);
    mockBucket.put(path(A, '2-b.jpg'), JPEG);
    await expect(verifyAvatarUpload(A, path(A, '1-a.png'))).resolves.toBeUndefined();
    await expect(verifyAvatarUpload(A, path(A, '2-b.jpg'))).resolves.toBeUndefined();
  });

  it('rejects another user\'s path without touching storage', async () => {
    mockBucket.put(path(B, '1-a.png'));
    await expect(verifyAvatarUpload(A, path(B, '1-a.png'))).rejects.toBeInstanceOf(ValidationError);
    expect(mockBucket.has(path(B, '1-a.png'))).toBe(true);
    expect(mockBucket.calls.remove).toEqual([]);
  });

  it('rejects a path whose object was never uploaded', async () => {
    await expect(verifyAvatarUpload(A, path(A, '1-none.png'))).rejects.toThrow('could not read the uploaded photo');
  });

  it('rejects, and deletes, an upload that is not an image (HTML named .png)', async () => {
    mockBucket.put(path(A, '1-evil.png'), HTML);
    await expect(verifyAvatarUpload(A, path(A, '1-evil.png'))).rejects.toThrow('must be a JPG, PNG or WebP');
    expect(mockBucket.has(path(A, '1-evil.png'))).toBe(false);
  });

  it('rejects, and deletes, an image over 5MB', async () => {
    mockBucket.put(path(A, '1-big.png'), Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]));
    await expect(verifyAvatarUpload(A, path(A, '1-big.png'))).rejects.toThrow('5MB or less');
    expect(mockBucket.has(path(A, '1-big.png'))).toBe(false);
  });
});

describe('removeStaleAvatars', () => {
  it('removes the replaced avatar and old unsaved uploads, keeps the new one and recent uploads', async () => {
    const keep = path(A, `${Date.now()}-new.png`);
    const previous = path(A, `${hoursAgo(48)}-prev.png`);
    const abandoned = path(A, `${hoursAgo(5)}-abandoned.png`);
    const inFlight = path(A, `${hoursAgo(0.1)}-inflight.png`);
    const otherUser = path(B, `${hoursAgo(99)}-theirs.png`);
    [keep, previous, abandoned, inFlight, otherUser].forEach((p) => mockBucket.put(p));

    await removeStaleAvatars(A, { keep, previous });

    expect(mockBucket.paths()).toEqual([keep, inFlight, otherUser].sort());
  });

  it('never deletes a "previous" path that is not the caller\'s', async () => {
    const theirs = path(B, '1-theirs.png');
    const keep = path(A, `${Date.now()}-new.png`);
    mockBucket.put(theirs); mockBucket.put(keep);
    await removeStaleAvatars(A, { keep, previous: theirs });
    expect(mockBucket.has(theirs)).toBe(true);
  });

  it('does not delete when the previous avatar is the one being kept', async () => {
    const p = path(A, `${hoursAgo(48)}-same.png`);
    mockBucket.put(p);
    await removeStaleAvatars(A, { keep: p, previous: p });
    expect(mockBucket.has(p)).toBe(true);
  });

  it('swallows storage failures', async () => {
    const keep = path(A, `${Date.now()}-new.png`);
    mockBucket.put(keep);
    mockBucket.failNext('list');
    await expect(removeStaleAvatars(A, { keep, previous: null })).resolves.toBeUndefined();
  });
});
