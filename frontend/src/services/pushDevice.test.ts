import { describe, it, expect, vi, beforeEach } from 'vitest';

const { fb, api } = vi.hoisted(() => ({
  fb: {
    getPermission: vi.fn(),
    requestPermission: vi.fn(),
    getPushToken: vi.fn(),
    deletePushToken: vi.fn(),
    getPushSupport: vi.fn(),
  },
  api: {
    registerPushToken: vi.fn(),
    unregisterPushToken: vi.fn(),
    updateNotificationPrefs: vi.fn(),
  },
}));
vi.mock('@/services/firebase', () => ({
  getPermission: () => fb.getPermission(),
  requestPermission: () => fb.requestPermission(),
  getPushToken: () => fb.getPushToken(),
  deletePushToken: () => fb.deletePushToken(),
  getPushSupport: () => fb.getPushSupport(),
}));

vi.mock('@/services/auth.service', () => ({ authService: api }));

import { useAuthStore } from '@/store/authStore';
import { readRegistration, writeRegistration, RESYNC_INTERVAL_MS } from '@/services/pushRegistration';
import { enableOnThisDevice, disableOnThisDevice, releaseThisDevice, syncDeviceToken, releaseForLogout } from './pushDevice';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.setState({ session: null, dbUser: null, memberships: [] });
  fb.getPermission.mockReturnValue('granted');
  fb.requestPermission.mockResolvedValue('granted');
  fb.getPushToken.mockResolvedValue('token-AAAAAAAAAA');
  fb.deletePushToken.mockResolvedValue(true);
  fb.getPushSupport.mockResolvedValue('supported');
  api.registerPushToken.mockResolvedValue({});
  api.unregisterPushToken.mockResolvedValue({ removed: true });
  api.updateNotificationPrefs.mockResolvedValue({});
});

describe('enableOnThisDevice', () => {
  it('already granted: gets a token, registers it with the backend, remembers it for this user — without prompting', async () => {
    const result = await enableOnThisDevice('u1');

    expect(result).toEqual({ status: 'enabled' });
    expect(fb.requestPermission).not.toHaveBeenCalled();
    expect(api.registerPushToken).toHaveBeenCalledWith('token-AAAAAAAAAA', 'web');
    expect(readRegistration()).toEqual(expect.objectContaining({ userId: 'u1', token: 'token-AAAAAAAAAA' }));
  });

  it('permission "default": prompts first, then continues once granted', async () => {
    fb.getPermission.mockReturnValue('default');
    const order: string[] = [];
    fb.requestPermission.mockImplementation(async () => { order.push('prompt'); fb.getPermission.mockReturnValue('granted'); return 'granted'; });
    fb.getPushToken.mockImplementation(async () => { order.push('token'); return 'token-AAAAAAAAAA'; });

    expect((await enableOnThisDevice('u1')).status).toBe('enabled');
    expect(order).toEqual(['prompt', 'token']);
  });

  it('prompts synchronously — before ANY other await — so the browser still sees the click as the cause', async () => {
    fb.getPermission.mockReturnValue('default');
    fb.requestPermission.mockResolvedValue('denied');

    const pending = enableOnThisDevice('u1');
    // no microtask has been flushed yet: the prompt must already have been requested
    expect(fb.requestPermission).toHaveBeenCalledTimes(1);
    await pending;
  });

  it('user blocks the prompt: reports denied, registers nothing', async () => {
    fb.getPermission.mockReturnValue('default');
    fb.requestPermission.mockResolvedValue('denied');

    expect(await enableOnThisDevice('u1')).toEqual({ status: 'denied' });
    expect(fb.getPushToken).not.toHaveBeenCalled();
    expect(api.registerPushToken).not.toHaveBeenCalled();
    expect(readRegistration()).toBeNull();
  });

  it('already blocked in the browser: reports denied without prompting (browsers would ignore it)', async () => {
    fb.getPermission.mockReturnValue('denied');
    expect(await enableOnThisDevice('u1')).toEqual({ status: 'denied' });
    expect(fb.requestPermission).not.toHaveBeenCalled();
  });

  it('user closes the prompt without choosing: reports dismissed', async () => {
    fb.getPermission.mockReturnValue('default');
    fb.requestPermission.mockResolvedValue('default');
    expect(await enableOnThisDevice('u1')).toEqual({ status: 'dismissed' });
    expect(api.registerPushToken).not.toHaveBeenCalled();
  });

  it('a backend failure surfaces and leaves no local registration behind', async () => {
    api.registerPushToken.mockRejectedValueOnce(new Error('500'));
    await expect(enableOnThisDevice('u1')).rejects.toThrow('500');
    expect(readRegistration()).toBeNull();
  });

  it('a Firebase failure surfaces and registers nothing', async () => {
    fb.getPushToken.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'token-failed' }));
    await expect(enableOnThisDevice('u1')).rejects.toMatchObject({ code: 'token-failed' });
    expect(api.registerPushToken).not.toHaveBeenCalled();
  });
});

describe('disableOnThisDevice', () => {
  it('turns the account preference off, then detaches this device', async () => {
    writeRegistration({ userId: 'u1', token: 'token-AAAAAAAAAA', syncedAt: 1 });

    await disableOnThisDevice();

    expect(api.updateNotificationPrefs).toHaveBeenCalledWith({ push_enabled: false });
    expect(api.unregisterPushToken).toHaveBeenCalledWith('token-AAAAAAAAAA');
    expect(fb.deletePushToken).toHaveBeenCalled();
    expect(readRegistration()).toBeNull();
  });

  it('if the preference update fails it throws and keeps the local registration (nothing half-disabled)', async () => {
    writeRegistration({ userId: 'u1', token: 'token-AAAAAAAAAA', syncedAt: 1 });
    api.updateNotificationPrefs.mockRejectedValueOnce(new Error('offline'));

    await expect(disableOnThisDevice()).rejects.toThrow('offline');
    expect(api.unregisterPushToken).not.toHaveBeenCalled();
    expect(readRegistration()).not.toBeNull();
  });

  it('device cleanup failures do not make the disable fail', async () => {
    writeRegistration({ userId: 'u1', token: 'token-AAAAAAAAAA', syncedAt: 1 });
    api.unregisterPushToken.mockRejectedValueOnce(new Error('net'));
    fb.deletePushToken.mockRejectedValueOnce(new Error('net'));

    await expect(disableOnThisDevice()).resolves.toBeUndefined();
    expect(readRegistration()).toBeNull();
  });
});

describe('releaseThisDevice', () => {
  it('is a no-op (touches nothing) when push was never enabled on this device', async () => {
    await releaseThisDevice();
    expect(api.unregisterPushToken).not.toHaveBeenCalled();
    expect(fb.deletePushToken).not.toHaveBeenCalled();
  });
});

describe('syncDeviceToken', () => {
  const REG = { userId: 'u1', token: 'token-AAAAAAAAAA' };

  it('skips when the account has push off', async () => {
    writeRegistration({ ...REG, syncedAt: 0 });
    expect(await syncDeviceToken('u1', false)).toBe('skipped');
    expect(fb.getPushToken).not.toHaveBeenCalled();
  });

  it('NEVER registers a device the user did not enable (single token per account: would steal push from their chosen device)', async () => {
    // account flag on (enabled on the phone), but this browser has no registration
    expect(await syncDeviceToken('u1', true)).toBe('skipped');
    expect(fb.getPushToken).not.toHaveBeenCalled();
    expect(api.registerPushToken).not.toHaveBeenCalled();
  });

  it('ignores another user\'s registration on a shared browser', async () => {
    writeRegistration({ userId: 'someone-else', token: 'other-token-1234', syncedAt: 0 });
    expect(await syncDeviceToken('u1', true)).toBe('skipped');
    expect(api.registerPushToken).not.toHaveBeenCalled();
  });

  it('skips (never prompts) when the browser permission was revoked', async () => {
    writeRegistration({ ...REG, syncedAt: 0 });
    fb.getPermission.mockReturnValue('denied');
    expect(await syncDeviceToken('u1', true)).toBe('skipped');
    expect(fb.getPushToken).not.toHaveBeenCalled();
  });

  it('skips on unsupported browsers', async () => {
    writeRegistration({ ...REG, syncedAt: 0 });
    fb.getPushSupport.mockResolvedValue('unsupported');
    expect(await syncDeviceToken('u1', true)).toBe('skipped');
  });

  it('unchanged token synced recently: no network call', async () => {
    writeRegistration({ ...REG, syncedAt: Date.now() });
    expect(await syncDeviceToken('u1', true)).toBe('unchanged');
    expect(api.registerPushToken).not.toHaveBeenCalled();
  });

  it('TOKEN ROTATION: a new FCM token is sent to the backend and remembered', async () => {
    writeRegistration({ ...REG, syncedAt: Date.now() });
    fb.getPushToken.mockResolvedValue('rotated-token-BBBB');

    expect(await syncDeviceToken('u1', true)).toBe('registered');
    expect(api.registerPushToken).toHaveBeenCalledWith('rotated-token-BBBB', 'web');
    expect(readRegistration()?.token).toBe('rotated-token-BBBB');
  });

  it('HEALING: an unchanged token is re-sent after the interval (covers a token the backend dropped as dead)', async () => {
    writeRegistration({ ...REG, syncedAt: Date.now() - RESYNC_INTERVAL_MS - 1000 });

    expect(await syncDeviceToken('u1', true)).toBe('registered');
    expect(api.registerPushToken).toHaveBeenCalledWith('token-AAAAAAAAAA', 'web');
  });

  it('a transient failure is swallowed (retried on the next app start) and keeps the registration', async () => {
    writeRegistration({ ...REG, syncedAt: 0 });
    api.registerPushToken.mockRejectedValueOnce(new Error('offline'));

    expect(await syncDeviceToken('u1', true)).toBe('failed');
    expect(readRegistration()?.syncedAt).toBe(0);
  });
});

describe('releaseForLogout', () => {
  it('does nothing without a session', async () => {
    writeRegistration({ userId: 'u1', token: 'token-AAAAAAAAAA', syncedAt: 1 });
    await releaseForLogout();
    expect(api.unregisterPushToken).not.toHaveBeenCalled();
  });

  it('detaches the device while signed in', async () => {
    useAuthStore.setState({ session: { access_token: 't', expires_in: 3600 } });
    writeRegistration({ userId: 'u1', token: 'token-AAAAAAAAAA', syncedAt: 1 });

    await releaseForLogout();

    expect(api.unregisterPushToken).toHaveBeenCalledWith('token-AAAAAAAAAA');
    expect(readRegistration()).toBeNull();
  });

  it('cannot stall sign-out: gives up after the timeout when the network hangs', async () => {
    vi.useFakeTimers();
    try {
      useAuthStore.setState({ session: { access_token: 't', expires_in: 3600 } });
      writeRegistration({ userId: 'u1', token: 'token-AAAAAAAAAA', syncedAt: 1 });
      api.unregisterPushToken.mockReturnValue(new Promise(() => {})); // never resolves

      const done = vi.fn();
      const p = releaseForLogout(4000).then(done);
      await vi.advanceTimersByTimeAsync(3999);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      await p;
      expect(done).toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
