// tests/unit/services/push_test.service.test.js
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/config/firebase', () => ({
  getMessaging: jest.fn(),
  getFirebaseApp: jest.fn(),
}));
jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const { getMessaging } = require('../../../src/config/firebase');
const { sendTestPush } = require('../../../src/services/push_test.service');
const db = require('../../../src/config/supabase').__mockInstance;

const send = jest.fn();
const userRow = (over = {}) => ({ data: { push_token: 'tok-1', push_token_platform: 'web', push_enabled: true, ...over }, error: null });

describe('services/push_test.service — sendTestPush', () => {
  beforeEach(() => {
    db.reset();
    send.mockReset();
    getMessaging.mockReturnValue({ send });
  });

  it('server has no Firebase credentials -> stage server_config, and the DB is never touched', async () => {
    getMessaging.mockReturnValue(null);

    const result = await sendTestPush({ userId: 'u1' });

    expect(result).toMatchObject({ ok: false, stage: 'server_config', code: 'server-not-configured' });
    expect(result.message).toMatch(/FIREBASE_SERVICE_ACCOUNT/);
    expect(db.getCalls().length).toBe(0);
  });

  it('push switched off -> stage preference, nothing sent', async () => {
    db.mockNextResponse(userRow({ push_enabled: false }));

    const result = await sendTestPush({ userId: 'u1' });

    expect(result).toMatchObject({ ok: false, stage: 'preference' });
    expect(send).not.toHaveBeenCalled();
  });

  it('no device token -> stage registration, nothing sent', async () => {
    db.mockNextResponse(userRow({ push_token: null }));

    const result = await sendTestPush({ userId: 'u1' });

    expect(result).toMatchObject({ ok: false, stage: 'registration', code: 'no-device-token' });
    expect(send).not.toHaveBeenCalled();
  });

  it('success -> ok:true, sent to the stored token with web icon', async () => {
    db.mockNextResponse(userRow());
    send.mockResolvedValue('projects/p/messages/123');

    const result = await sendTestPush({ userId: 'u1' });

    expect(result).toEqual({ ok: true, platform: 'web', message_id: 'projects/p/messages/123' });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      token: 'tok-1',
      notification: expect.objectContaining({ title: 'Kith test notification' }),
      webpush: { notification: { icon: '/icons/icon-192.png' } },
    }));
    // The message must carry a body, or the device shows an empty notification.
    expect(send.mock.calls[0][0].notification.body).toBeTruthy();
  });

  it('delay: checks first, waits, then sends (so you can leave the app in between)', async () => {
    const order = [];
    const sleep = jest.fn(async () => { order.push('sleep'); });
    db.mockNextResponse(userRow());
    send.mockImplementation(async () => { order.push('send'); return 'id'; });

    await sendTestPush({ userId: 'u1', delaySeconds: 10, sleep });

    expect(sleep).toHaveBeenCalledWith(10_000);
    expect(order).toEqual(['sleep', 'send']);
  });

  it('delay: does not wait when the setup is broken, and is capped at 30 seconds', async () => {
    const sleep = jest.fn(async () => {});
    getMessaging.mockReturnValue(null);
    await sendTestPush({ userId: 'u1', delaySeconds: 10, sleep });
    expect(sleep).not.toHaveBeenCalled();

    getMessaging.mockReturnValue({ send });
    send.mockResolvedValue('id');
    db.mockNextResponse(userRow());
    await sendTestPush({ userId: 'u1', delaySeconds: 9999, sleep });
    expect(sleep).toHaveBeenCalledWith(30_000);
  });

  it('dead token -> stage fcm, token cleared for that user and that exact token', async () => {
    db.mockNextResponse(userRow());
    db.mockNextResponse({ data: null, error: null }); // the clearing update
    send.mockRejectedValue(Object.assign(new Error('gone'), { code: 'messaging/registration-token-not-registered' }));

    const result = await sendTestPush({ userId: 'u1' });

    expect(result).toMatchObject({ ok: false, stage: 'fcm', code: 'messaging/registration-token-not-registered' });
    const clear = db.getCalls().find((c) => c.method === 'update' && c.args[0]?.push_token === null);
    expect(clear).toBeDefined();
    const eqs = db.getCalls().filter((c) => c.method === 'eq').map((c) => c.args.join('='));
    expect(eqs).toEqual(expect.arrayContaining(['id=u1', 'push_token=tok-1']));
  });

  it.each([
    ['messaging/mismatched-credential', /different Firebase projects/],
    ['messaging/sender-id-mismatch', /different Firebase project/],
    ['messaging/third-party-auth-error', /VAPID/],
    ['messaging/authentication-error', /FIREBASE_SERVICE_ACCOUNT/],
  ])('%s -> actionable hint, token kept', async (code, hint) => {
    db.mockNextResponse(userRow());
    send.mockRejectedValue(Object.assign(new Error('x'), { code }));

    const result = await sendTestPush({ userId: 'u1' });

    expect(result).toMatchObject({ ok: false, stage: 'fcm', code });
    expect(result.message).toMatch(hint);
    expect(db.getCalls().some((c) => c.method === 'update')).toBe(false);
  });

  it('unknown FCM error -> surfaces the code and a truncated message', async () => {
    db.mockNextResponse(userRow());
    send.mockRejectedValue(Object.assign(new Error('boom '.repeat(200)), { code: 'messaging/something-new' }));

    const result = await sendTestPush({ userId: 'u1' });

    expect(result.code).toBe('messaging/something-new');
    expect(result.message).toContain('messaging/something-new');
    expect(result.message.length).toBeLessThan(450);
  });

  it('a database error is thrown (a real fault, not a diagnosis)', async () => {
    db.mockNextResponse({ data: null, error: { message: 'db down' } });
    await expect(sendTestPush({ userId: 'u1' })).rejects.toThrow('db down');
  });
});
