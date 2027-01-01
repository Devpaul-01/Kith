'use strict';

jest.mock('../../../src/config/supabase', () => ({ supabaseAdmin: { from: jest.fn() }, supabase: {} }));
jest.mock('../../../src/services/storage.service', () => ({
  generateDownloadUrls: jest.fn(),
  isOwnAvatarPath: (userId, path) => typeof path === 'string' && path.startsWith(`users/${userId}/avatars/`),
}));
jest.mock('../../../src/utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const { supabaseAdmin } = require('../../../src/config/supabase');
const { generateDownloadUrls } = require('../../../src/services/storage.service');
const avatars = require('../../../src/services/avatar.service');

const member = (id, userId, avatar_url, extra = {}) => ({
  id, user_id: userId, deleted_at: null, users: { avatar_url, deleted_at: null }, ...extra,
});

let query;
function givenMembers(rows, error = null) {
  query = { select: jest.fn(() => query), eq: jest.fn(() => query), in: jest.fn(async () => ({ data: rows, error })) };
  supabaseAdmin.from.mockReturnValue(query);
}

beforeEach(() => {
  jest.clearAllMocks();
  avatars._clearSignedCache();
  generateDownloadUrls.mockImplementation(async (paths) => new Map(paths.map((p) => [p, `https://signed/${p}`])));
});

describe('services/avatar.service', () => {
  it('maps each member to their own picture with one query and one signing call', async () => {
    givenMembers([member('m1', 'u1', 'users/u1/avatars/a.png'), member('m2', 'u2', 'users/u2/avatars/b.png')]);

    const rows = await avatars.withMemberAvatars('w1', [{ by: 'm2' }, { by: 'm1' }, { by: 'm2' }, { by: null }], { by: 'url' });

    expect(rows.map((r) => r.url)).toEqual([
      'https://signed/users/u2/avatars/b.png', 'https://signed/users/u1/avatars/a.png',
      'https://signed/users/u2/avatars/b.png', null,
    ]);
    expect(supabaseAdmin.from).toHaveBeenCalledTimes(1);
    expect(generateDownloadUrls).toHaveBeenCalledTimes(1);
    expect(query.eq).toHaveBeenCalledWith('workspace_id', 'w1');
    expect(query.in).toHaveBeenCalledWith('id', ['m2', 'm1']);
  });

  it("never signs a path inside another user's folder", async () => {
    givenMembers([member('m1', 'u1', 'users/u2/avatars/b.png')]);
    expect((await avatars.getMemberAvatars('w1', ['m1'])).size).toBe(0);
  });

  it('passes Google pictures through and drops other external hosts', async () => {
    givenMembers([
      member('m1', 'u1', 'https://lh3.googleusercontent.com/a/photo'),
      member('m2', 'u2', 'https://tracker.example.com/p.png'),
      member('m3', 'u3', 'https://googleusercontent.com.evil.test/p.png'),
      member('m4', 'u4', 'http://lh3.googleusercontent.com/a/photo'),
    ]);
    const found = await avatars.getMemberAvatars('w1', ['m1', 'm2', 'm3', 'm4']);
    expect([...found]).toEqual([['m1', 'https://lh3.googleusercontent.com/a/photo']]);
  });

  it('shows nothing for removed members, deleted accounts, proxies and members without a picture', async () => {
    givenMembers([
      member('m1', 'u1', 'users/u1/avatars/a.png', { deleted_at: '2026-01-01' }),
      member('m2', 'u2', 'users/u2/avatars/a.png', { users: { avatar_url: 'users/u2/avatars/a.png', deleted_at: '2026-01-01' } }),
      member('m3', null, null, { users: null }),
      member('m4', 'u4', null),
    ]);
    expect((await avatars.getMemberAvatars('w1', ['m1', 'm2', 'm3', 'm4'])).size).toBe(0);
  });

  it('reuses a signed URL until the picture changes', async () => {
    givenMembers([member('m1', 'u1', 'users/u1/avatars/old.png')]);
    await avatars.getMemberAvatars('w1', ['m1']);
    await avatars.getMemberAvatars('w1', ['m1']);
    expect(generateDownloadUrls).toHaveBeenLastCalledWith([], 86400);

    givenMembers([member('m1', 'u1', 'users/u1/avatars/new.png')]);
    const found = await avatars.getMemberAvatars('w1', ['m1']);
    expect(found.get('m1')).toBe('https://signed/users/u1/avatars/new.png');
  });

  it('returns rows without pictures, not an error, when lookup or signing fails', async () => {
    givenMembers(null, { message: 'down' });
    await expect(avatars.withMemberAvatars('w1', [{ id: 'm1' }], { id: 'url' })).resolves.toEqual([{ id: 'm1', url: null }]);

    givenMembers([member('m1', 'u1', 'users/u1/avatars/a.png')]);
    generateDownloadUrls.mockRejectedValue(new Error('storage down'));
    await expect(avatars.withMemberAvatar('w1', { id: 'm1' }, { id: 'url' })).resolves.toEqual({ id: 'm1', url: null });
  });
});
