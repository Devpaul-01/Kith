// tests/unit/services/auth.profile.test.js
// Profile + contact service behaviour: response whitelist (PROF-07), avatar lifecycle (PROF-01),
// contact error mapping and editing (PROF-02/09).
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return {
    supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client,
    createStatelessAuthClient: jest.fn(() => instance.client), __mockInstance: instance,
  };
});
jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../../src/queues');
jest.mock('../../../src/services/storage.service', () => ({
  generateUploadUrl: jest.fn(),
  deleteFile: jest.fn().mockResolvedValue(undefined),
  resolveAvatarUrl: jest.fn(async (_id, stored) => (stored ? `signed:${stored}` : null)),
  verifyAvatarUpload: jest.fn().mockResolvedValue(undefined),
  removeStaleAvatars: jest.fn().mockResolvedValue(undefined),
}));

const authService = require('../../../src/services/auth.service');
const storage = require('../../../src/services/storage.service');
const { ConflictError, NotFoundError, ValidationError } = require('../../../src/utils/errors');
const mock = require('../../../src/config/supabase').__mockInstance;

const UID = '11111111-1111-4111-8111-111111111111';
const NEW = `users/${UID}/avatars/2-new.png`;
const OLD = `users/${UID}/avatars/1-old.png`;
const INTERNAL_ROW = {
  id: UID, email: 'a@b.co', full_name: 'Ada', bio: null, country_of_residence: 'NG', avatar_url: OLD, timezone: 'UTC',
  preferred_language: 'en', auth_provider: 'email', push_enabled: false, email_digest_enabled: true,
  created_at: 'c', updated_at: 'u',
  push_token: 'secret-token', push_token_platform: 'web', last_seen_at: 'x', deleted_at: null,
};

beforeEach(() => { mock.reset(); jest.clearAllMocks(); });

describe('response whitelist (PROF-07)', () => {
  const INTERNAL = ['push_token', 'push_token_platform', 'last_seen_at', 'deleted_at'];

  it('updateProfile never returns internal columns, and resolves the avatar', async () => {
    mock.mockNextResponse({ data: { avatar_url: OLD }, error: null });
    mock.mockNextResponse({ data: { ...INTERNAL_ROW, avatar_url: NEW }, error: null });
    const user = await authService.updateProfile({ userId: UID, data: { avatar_url: NEW } });
    for (const f of INTERNAL) expect(user).not.toHaveProperty(f);
    expect(user.avatar_url).toBe(`signed:${NEW}`);
    expect(user.full_name).toBe('Ada');
  });

  it('the no-op update path is sanitised too', async () => {
    mock.mockNextResponse({ data: INTERNAL_ROW, error: null });
    const user = await authService.updateProfile({ userId: UID, data: {} });
    for (const f of INTERNAL) expect(user).not.toHaveProperty(f);
  });

  it('getMe is sanitised', async () => {
    mock.mockNextResponse({ data: [], error: null });
    const { user } = await authService.getMe({ userId: UID, dbUser: INTERNAL_ROW });
    for (const f of INTERNAL) expect(user).not.toHaveProperty(f);
    expect(user.avatar_url).toBe(`signed:${OLD}`);
  });

  it('keeps every field the profile client uses', async () => {
    mock.mockNextResponse({ data: [], error: null });
    const { user } = await authService.getMe({ userId: UID, dbUser: INTERNAL_ROW });
    expect(Object.keys(user).sort()).toEqual([
      'auth_provider', 'avatar_url', 'bio', 'country_of_residence', 'created_at', 'email', 'email_digest_enabled',
      'full_name', 'id', 'preferred_language', 'push_enabled', 'timezone', 'updated_at',
    ]);
  });

  it('a missing user stays null', async () => {
    mock.mockNextResponse({ data: [], error: null });
    expect((await authService.getMe({ userId: UID, dbUser: null })).user).toBeNull();
  });
});

describe('avatar lifecycle (PROF-01)', () => {
  it('verifies the upload BEFORE writing, then cleans up what it replaced', async () => {
    const order = [];
    storage.verifyAvatarUpload.mockImplementationOnce(async () => { order.push('verify'); });
    storage.removeStaleAvatars.mockImplementationOnce(async () => { order.push('cleanup'); });
    mock.mockNextResponse({ data: { avatar_url: OLD }, error: null });
    mock.mockNextResponse({ data: { ...INTERNAL_ROW, avatar_url: NEW }, error: null });

    await authService.updateProfile({ userId: UID, data: { avatar_url: NEW } });

    expect(storage.verifyAvatarUpload).toHaveBeenCalledWith(UID, NEW);
    expect(storage.removeStaleAvatars).toHaveBeenCalledWith(UID, { keep: NEW, previous: OLD });
    expect(mock.getCalls().some((c) => c.method === 'update')).toBe(true);
    expect(order).toEqual(['verify', 'cleanup']);
  });

  it('a rejected upload changes nothing and deletes nothing', async () => {
    storage.verifyAvatarUpload.mockRejectedValueOnce(new ValidationError('missing', 'avatar_url'));
    await expect(authService.updateProfile({ userId: UID, data: { avatar_url: NEW } })).rejects.toBeInstanceOf(ValidationError);
    expect(mock.getCalls().some((c) => c.method === 'update')).toBe(false);
    expect(storage.deleteFile).not.toHaveBeenCalled();
    expect(storage.removeStaleAvatars).not.toHaveBeenCalled();
  });

  it('when the save fails, the new upload is removed and the old avatar is left alone', async () => {
    mock.mockNextResponse({ data: { avatar_url: OLD }, error: null });
    mock.mockNextResponse({ data: null, error: { message: 'boom', code: '08006' } });
    mock.mockNextResponse({ data: { avatar_url: OLD }, error: null }); // re-read: still the old one
    await expect(authService.updateProfile({ userId: UID, data: { avatar_url: NEW } })).rejects.toThrow('boom');
    expect(storage.deleteFile).toHaveBeenCalledTimes(1);
    expect(storage.deleteFile).toHaveBeenCalledWith(NEW);
    expect(storage.removeStaleAvatars).not.toHaveBeenCalled();
  });

  it('if the "failed" save actually landed, the new file is NOT deleted', async () => {
    mock.mockNextResponse({ data: { avatar_url: OLD }, error: null });
    mock.mockNextResponse({ data: null, error: { message: 'timeout' } });
    mock.mockNextResponse({ data: { avatar_url: NEW }, error: null });
    await expect(authService.updateProfile({ userId: UID, data: { avatar_url: NEW } })).rejects.toThrow('timeout');
    expect(storage.deleteFile).not.toHaveBeenCalled();
  });

  it('updates that do not touch the avatar never touch storage', async () => {
    mock.mockNextResponse({ data: INTERNAL_ROW, error: null });
    await authService.updateProfile({ userId: UID, data: { full_name: 'Ada L' } });
    expect(storage.verifyAvatarUpload).not.toHaveBeenCalled();
    expect(storage.removeStaleAvatars).not.toHaveBeenCalled();
  });
});

describe('contacts — error mapping and editing', () => {
  it('a unique violation becomes a 409, not a 500', async () => {
    mock.mockNextRpcResponse({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "user_contacts_user_id_type_value_key"' } });
    const err = await authService.updateContact({ userId: UID, contactId: UID, changes: { value: 'x' } }).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).not.toMatch(/user_contacts_user_id/);
  });

  it('other database codes are kept so the error handler can classify them', async () => {
    mock.mockNextRpcResponse({ data: null, error: { code: '22P05', message: 'unsupported Unicode escape sequence' } });
    const err = await authService.upsertContact({ userId: UID, type: 'phone', value: 'x' }).catch((e) => e);
    expect(err.code).toBe('22P05');
  });

  it('editing a contact that is not the caller\'s is a 404', async () => {
    mock.mockNextRpcResponse({ data: null, error: null });
    await expect(authService.updateContact({ userId: UID, contactId: UID, changes: { value: 'x' } })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('sends only the fields that changed, and null clears a field', async () => {
    mock.mockNextRpcResponse({ data: { id: UID }, error: null });
    await authService.updateContact({ userId: UID, contactId: UID, changes: { value: 'x', label: null, is_primary: undefined } });
    const [call] = mock.getRpcCalls();
    expect(call.fnName).toBe('update_user_contact');
    expect(call.params).toEqual({ p_user_id: UID, p_contact_id: UID, p_changes: { value: 'x', label: '' } });
  });

  it('bulk replace errors keep their code too', async () => {
    mock.mockNextRpcResponse({ data: null, error: { code: '23505', message: 'dup' } });
    await expect(authService.updateContacts({ userId: UID, contacts: [{ type: 'phone', value: '1' }] })).rejects.toBeInstanceOf(ConflictError);
  });
});
