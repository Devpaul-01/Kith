// tests/unit/services/notification_delivery.service.test.js
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return {
    supabaseAdmin: instance.client,
    supabase: instance.client,
    supabaseAuth: instance.client,
    __mockInstance: instance,
  };
});
jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/config/firebase', () => require('../../mocks/firebase.mock'));
jest.mock('../../../src/config/resend', () => require('../../mocks/resend.mock'));
jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const { deliverNotification } = require('../../../src/services/notification_delivery.service');
const { __mockMessagingSend, __setMessaging } = require('../../mocks/firebase.mock');
const { __mockEmailsSend } = require('../../mocks/resend.mock');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const baseJob = {
  notification_id: 'notif-1', delivery_id: 'delivery-1', channel: 'push',
  recipient_user_id: 'user-1', push_token: 'tok-1', push_token_platform: 'ios', push_enabled: true,
  email: 'a@b.com', email_digest_enabled: true, title: 'Hi', body: 'Body',
  reference_type: 'task', reference_id: 't1', workspace_id: 'ws-1',
};

describe('services/notification_delivery.service — deliverNotification', () => {
  beforeEach(() => {
    mockSupabaseInstance.reset();
    __mockMessagingSend.mockClear();
    __mockEmailsSend.mockClear();
  });

  it('idempotency: already-delivered -> skips entirely, zero further client calls', async () => {
    mockSupabaseInstance.mockNextResponse({ data: { status: 'delivered' }, error: null });

    await deliverNotification(baseJob);

    expect(__mockMessagingSend).not.toHaveBeenCalled();
    expect(mockSupabaseInstance.getCalls().filter((c) => c.method === 'update').length).toBe(0);
  });

  describe('push channel', () => {
    it('push disabled -> status "skipped", not "failed"', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({ ...baseJob, push_enabled: false });

      const skipUpdate = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'skipped');
      expect(skipUpdate).toBeDefined();
      expect(skipUpdate.args[0].error_message).toMatch(/^push-disabled/); // the reason is recorded, not silent
      expect(__mockMessagingSend).not.toHaveBeenCalled();
    });

    it('missing push_token -> status "skipped"', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({ ...baseJob, push_token: null });

      const skipUpdate = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'skipped');
      expect(skipUpdate).toBeDefined();
    });

    it('Firebase not configured on the worker -> skipped WITH the reason recorded and logged', async () => {
      __setMessaging(null);
      try {
        mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
        mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
        mockSupabaseInstance.mockNextResponse({ data: null, error: null });
        mockSupabaseInstance.mockNextResponse({ data: null, error: null });

        await deliverNotification(baseJob);

        const skipUpdate = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'skipped');
        expect(skipUpdate.args[0].error_message).toMatch(/^firebase-not-configured.*FIREBASE_SERVICE_ACCOUNT/);
        expect(require('../../../src/utils/logger').warn).toHaveBeenCalledWith('Push skipped', expect.objectContaining({ reason: expect.stringContaining('firebase-not-configured') }));
      } finally {
        __setMessaging(undefined);
      }
    });

    it('PUSH TOKEN ROTATION: job\'s push_token no longer matches user\'s current token -> "skipped"', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { push_token: 'DIFFERENT-TOKEN' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification(baseJob);

      expect(__mockMessagingSend).not.toHaveBeenCalled();
      const skipUpdate = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'skipped');
      expect(skipUpdate).toBeDefined();
    });

    it('successful push send -> status "delivered", delivered_at set', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { push_token: 'tok-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification(baseJob);

      expect(__mockMessagingSend).toHaveBeenCalledWith(expect.objectContaining({ token: 'tok-1' }));
      const deliveredUpdate = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'delivered');
      expect(deliveredUpdate).toBeDefined();
    });

    it('includes the notification type in the push data so the client can open the right sub-page', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { push_token: 'tok-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({ ...baseJob, type: 'task_assigned', reference_type: 'container', reference_id: 'c1' });

      expect(__mockMessagingSend).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ type: 'task_assigned', reference_type: 'container', reference_id: 'c1' }),
      }));
    });

    it('sends an empty type for a job queued before type was added (all data values must be strings)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { push_token: 'tok-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification(baseJob);

      expect(__mockMessagingSend).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ type: '' }),
      }));
    });

    it('web platform includes webpush notification config', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { push_token: 'tok-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({ ...baseJob, push_token_platform: 'web' });

      expect(__mockMessagingSend).toHaveBeenCalledWith(expect.objectContaining({ webpush: expect.any(Object) }));
    });
  });

  describe('email channel', () => {
    it('REGRESSION: email_digest_enabled === false -> "skipped", no email sent', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({ ...baseJob, channel: 'email', email_digest_enabled: false });

      expect(__mockEmailsSend).not.toHaveBeenCalled();
    });

    it('email_digest_enabled undefined (legacy user row) -> fails open, email IS sent', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({ ...baseJob, channel: 'email', email_digest_enabled: undefined });

      expect(__mockEmailsSend).toHaveBeenCalled();
    });

    it('missing email address -> "skipped"', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({ ...baseJob, channel: 'email', email: null });

      expect(__mockEmailsSend).not.toHaveBeenCalled();
    });

    it('ADVERSARIAL XSS: title/body with <script>/&/" are escaped in the HTML email body', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({
        ...baseJob, channel: 'email',
        title: '<script>alert(1)</script>', body: 'Tom & "Jerry" <b>bold</b>',
      });

      const sentHtml = __mockEmailsSend.mock.calls[0][0].html;
      expect(sentHtml).not.toContain('<script>alert(1)</script>');
      expect(sentHtml).toContain('&lt;script&gt;');
      expect(sentHtml).toContain('Tom &amp; &quot;Jerry&quot; &lt;b&gt;bold&lt;/b&gt;');
    });

    it('successful email send -> status "delivered"', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification({ ...baseJob, channel: 'email' });

      const deliveredUpdate = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'delivered');
      expect(deliveredUpdate).toBeDefined();
    });
  });

  describe('failure handling — re-throws for BullMQ retry', () => {
    it('a send failure marks status "failed" with a truncated error message, AND re-throws', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { push_token: 'tok-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      __mockMessagingSend.mockRejectedValueOnce(new Error('FCM unreachable'));

      await expect(deliverNotification(baseJob)).rejects.toThrow('FCM unreachable');

      const failedUpdate = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.status === 'failed');
      expect(failedUpdate.args[0].error_message).toBe('FCM unreachable');
    });
  });

  describe('dead FCM tokens — clear them instead of retrying forever', () => {
    function seedPushPath() {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { push_token: 'tok-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    }
    const fcmError = (code) => Object.assign(new Error('Requested entity was not found.'), { code });

    it.each(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'])(
      '%s -> clears the stored token, marks the delivery failed, and does NOT re-throw (no pointless retries)',
      async (code) => {
        seedPushPath();
        __mockMessagingSend.mockRejectedValueOnce(fcmError(code));

        await expect(deliverNotification(baseJob)).resolves.toBeUndefined();

        const calls = mockSupabaseInstance.getCalls();
        const clear = calls.find((c) => c.method === 'update' && c.args[0]?.push_token === null);
        expect(clear.args[0]).toEqual(expect.objectContaining({ push_token: null, push_token_platform: null }));
        // never touches the push_enabled preference
        expect(clear.args[0]).not.toHaveProperty('push_enabled');
        // scoped to this user AND this exact token, so a newly registered token is never wiped
        expect(calls.find((c) => c.method === 'eq' && c.args[0] === 'push_token' && c.args[1] === 'tok-1')).toBeDefined();
        expect(calls.find((c) => c.method === 'eq' && c.args[0] === 'id' && c.args[1] === 'user-1')).toBeDefined();
        const failed = calls.find((c) => c.method === 'update' && c.args[0]?.status === 'failed');
        expect(failed.args[0].error_message).toMatch(/not found/);
      },
    );

    it('also recognises the code on err.errorInfo (firebase-admin error shape)', async () => {
      seedPushPath();
      const err = Object.assign(new Error('gone'), { errorInfo: { code: 'messaging/registration-token-not-registered' } });
      __mockMessagingSend.mockRejectedValueOnce(err);

      await expect(deliverNotification(baseJob)).resolves.toBeUndefined();
      expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.push_token === null)).toBeDefined();
    });

    it('a transient FCM error (quota/unavailable) still re-throws for BullMQ retry and keeps the token', async () => {
      seedPushPath();
      __mockMessagingSend.mockRejectedValueOnce(fcmError('messaging/server-unavailable'));

      await expect(deliverNotification(baseJob)).rejects.toThrow();
      expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.push_token === null)).toBeUndefined();
    });

    it('an unrelated invalid-argument error does not clear the token', async () => {
      seedPushPath();
      __mockMessagingSend.mockRejectedValueOnce(fcmError('messaging/invalid-argument'));

      await expect(deliverNotification(baseJob)).rejects.toThrow();
      expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.push_token === null)).toBeUndefined();
    });

    it('email failures never touch push tokens', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 0 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      __mockEmailsSend.mockRejectedValueOnce(fcmError('messaging/registration-token-not-registered'));

      await expect(deliverNotification({ ...baseJob, channel: 'email' })).rejects.toThrow();
      expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.push_token === null)).toBeUndefined();
    });
  });

  describe('retry bookkeeping', () => {
    it('increments retry_count and sets last_attempt_at on every attempt', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { status: 'pending' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { retry_count: 2 }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { push_token: 'tok-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await deliverNotification(baseJob);

      const attemptUpdate = mockSupabaseInstance.getCalls().find((c) => c.method === 'update' && c.args[0]?.retry_count !== undefined);
      expect(attemptUpdate.args[0].retry_count).toBe(3);
      expect(attemptUpdate.args[0]).toHaveProperty('last_attempt_at');
    });
  });
});
