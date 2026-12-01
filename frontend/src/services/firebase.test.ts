import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const getToken = vi.fn();
const deleteToken = vi.fn();
const onMessage = vi.fn();
const isSupported = vi.fn();
const getMessaging = vi.fn(() => ({ kind: 'messaging' }));
const initializeApp = vi.fn(() => ({ kind: 'app' }));
const getApps = vi.fn(() => [] as unknown[]);

vi.mock('firebase/app', () => ({
  initializeApp: (...a: unknown[]) => initializeApp(...(a as [])),
  getApps: () => getApps(),
}));
vi.mock('firebase/messaging', () => ({
  getMessaging: (...a: unknown[]) => getMessaging(...(a as [])),
  getToken: (...a: unknown[]) => getToken(...a),
  deleteToken: (...a: unknown[]) => deleteToken(...a),
  onMessage: (...a: unknown[]) => onMessage(...a),
  isSupported: () => isSupported(),
}));

import * as fb from './firebase';

const ENV = {
  VITE_FIREBASE_API_KEY: 'key',
  VITE_FIREBASE_AUTH_DOMAIN: 'p.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'proj',
  VITE_FIREBASE_STORAGE_BUCKET: 'p.appspot.com',
  VITE_FIREBASE_MESSAGING_SENDER_ID: 'sender',
  VITE_FIREBASE_APP_ID: 'app',
  VITE_FIREBASE_VAPID_KEY: 'vapid',
};

function setEnv(env: Record<string, string>) {
  for (const k of Object.keys(ENV)) vi.stubEnv(k, '');
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

function setPermission(p: NotificationPermission | undefined, request = vi.fn(async () => 'granted' as NotificationPermission)) {
  if (p === undefined) { delete (window as any).Notification; return request; }
  (window as any).Notification = { permission: p, requestPermission: request };
  return request;
}

function fakeRegistration(state: 'active' | 'installing' = 'active') {
  const listeners: Array<() => void> = [];
  const incoming: any = {
    state: 'installing',
    addEventListener: (_: string, fn: () => void) => listeners.push(fn),
    removeEventListener: vi.fn(),
  };
  const reg: any = {
    active: state === 'active' ? {} : null,
    installing: state === 'installing' ? incoming : null,
    waiting: null,
    update: vi.fn(async () => undefined),
  };
  return { reg, activate: () => { incoming.state = 'activated'; listeners.forEach((l) => l()); } };
}

let register: ReturnType<typeof vi.fn> & ((...a: any[]) => any);
function setServiceWorker(reg: unknown, fail = false) {
  register = vi.fn(async () => { if (fail) throw new Error('blocked'); return reg; }) as typeof register;
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
}

function setUserAgent(ua: string, touch = 0) {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua });
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touch });
}
const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/605.1.15';

beforeEach(() => {
  vi.clearAllMocks();
  fb.__resetFirebaseForTests();
  setEnv(ENV);
  setUserAgent(DESKTOP_UA);
  setPermission('granted');
  (window as any).PushManager = function PushManager() {};
  window.matchMedia = vi.fn(() => ({ matches: false })) as any;
  isSupported.mockResolvedValue(true);
  getApps.mockReturnValue([]);
  getToken.mockResolvedValue('fcm-token-123456789');
  const { reg } = fakeRegistration('active');
  setServiceWorker(reg);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('services/firebase — configuration', () => {
  it('is configured only when every required value (incl. VAPID key) is present', () => {
    expect(fb.isFirebaseConfigured()).toBe(true);
    for (const key of ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_MESSAGING_SENDER_ID', 'VITE_FIREBASE_APP_ID', 'VITE_FIREBASE_VAPID_KEY']) {
      setEnv({ ...ENV, [key]: '' });
      expect(fb.isFirebaseConfigured()).toBe(false);
    }
  });

  it('builds the worker URL with the public config as query params', () => {
    const url = new URL(fb.messagingWorkerUrl(), 'https://x.test');
    expect(url.pathname).toBe('/firebase-messaging-sw.js');
    expect(url.searchParams.get('apiKey')).toBe('key');
    expect(url.searchParams.get('messagingSenderId')).toBe('sender');
    expect(url.searchParams.get('appId')).toBe('app');
    expect(url.searchParams.has('vapid')).toBe(false);
    expect(url.search).not.toMatch(/vapid/i); // VAPID key is never needed by the worker
  });
});

describe('services/firebase — getPushSupport', () => {
  it('not-configured when env is missing (feature hidden, nothing loaded)', async () => {
    setEnv({});
    expect(await fb.getPushSupport()).toBe('not-configured');
    expect(isSupported).not.toHaveBeenCalled();
  });

  it('supported on a capable browser', async () => {
    expect(await fb.getPushSupport()).toBe('supported');
  });

  it('unsupported when the browser lacks PushManager / Notification / service workers', async () => {
    delete (window as any).PushManager;
    expect(await fb.getPushSupport()).toBe('unsupported');
    (window as any).PushManager = function () {};
    setPermission(undefined);
    expect(await fb.getPushSupport()).toBe('unsupported');
  });

  it('unsupported when the SDK says so or its check throws (e.g. private-mode IndexedDB)', async () => {
    isSupported.mockResolvedValueOnce(false);
    expect(await fb.getPushSupport()).toBe('unsupported');
    isSupported.mockRejectedValueOnce(new Error('idb'));
    expect(await fb.getPushSupport()).toBe('unsupported');
  });

  it('ios-install-required on iPhone Safari outside the installed app', async () => {
    setUserAgent(IPHONE_UA);
    expect(await fb.getPushSupport()).toBe('ios-install-required');
  });

  it('iPadOS (reports as a Mac, but touch-capable) is recognised too', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5);
    expect(await fb.getPushSupport()).toBe('ios-install-required');
  });

  it('on iOS, an installed (standalone) app is treated as capable', async () => {
    setUserAgent(IPHONE_UA);
    window.matchMedia = vi.fn(() => ({ matches: true })) as any;
    expect(await fb.getPushSupport()).toBe('supported');
  });

  it('a real desktop Mac (no touch) is not mistaken for an iPad', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 0);
    expect(await fb.getPushSupport()).toBe('supported');
  });
});

describe('services/firebase — permission', () => {
  it('getPermission reflects Notification.permission, or "unsupported"', () => {
    setPermission('denied');
    expect(fb.getPermission()).toBe('denied');
    setPermission(undefined);
    expect(fb.getPermission()).toBe('unsupported');
  });

  it('requestPermission calls the browser prompt and returns the answer', async () => {
    const req = setPermission('default', vi.fn(async () => 'denied' as NotificationPermission));
    expect(await fb.requestPermission()).toBe('denied');
    expect(req).toHaveBeenCalledTimes(1);
  });
});

describe('services/firebase — getPushToken', () => {
  it.each(['default', 'denied'] as const)(
    'NEVER prompts or touches Firebase when permission is %s (getToken() would itself prompt)',
    async (perm) => {
      const req = setPermission(perm);
      await expect(fb.getPushToken()).rejects.toMatchObject({ name: 'PushError', code: 'permission-required' });
      expect(req).not.toHaveBeenCalled();
      expect(getToken).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(initializeApp).not.toHaveBeenCalled();
    },
  );

  it('registers the worker at the FCM scope with config, then gets a token with the VAPID key', async () => {
    const token = await fb.getPushToken();

    expect(token).toBe('fcm-token-123456789');
    const [url, opts] = register.mock.calls[0];
    expect(url).toMatch(/^\/firebase-messaging-sw\.js\?/);
    expect(opts).toEqual({ scope: '/firebase-cloud-messaging-push-scope' });
    expect(getToken).toHaveBeenCalledWith({ kind: 'messaging' }, expect.objectContaining({ vapidKey: 'vapid' }));
    expect(initializeApp).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'key', projectId: 'proj' }));
  });

  it('reuses an existing Firebase app and a single messaging instance across calls', async () => {
    getApps.mockReturnValue([{ kind: 'existing-app' }]);
    await fb.getPushToken();
    await fb.getPushToken();
    expect(initializeApp).not.toHaveBeenCalled();
    expect(getMessaging).toHaveBeenCalledTimes(1);
  });

  it('waits for a still-installing worker to activate before asking for a token', async () => {
    const { reg, activate } = fakeRegistration('installing');
    setServiceWorker(reg);

    const pending = fb.getPushToken();
    await vi.waitFor(() => expect(register).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(getToken).not.toHaveBeenCalled();

    activate();
    await expect(pending).resolves.toBe('fcm-token-123456789');
    expect(getToken).toHaveBeenCalledTimes(1);
  });

  it('wraps a worker registration failure as sw-registration-failed', async () => {
    setServiceWorker(null, true);
    await expect(fb.getPushToken()).rejects.toMatchObject({ code: 'sw-registration-failed' });
    expect(getToken).not.toHaveBeenCalled();
  });

  it('wraps an SDK failure as token-failed, keeping the cause', async () => {
    const cause = new Error('messaging/token-subscribe-failed');
    getToken.mockRejectedValueOnce(cause);
    await expect(fb.getPushToken()).rejects.toMatchObject({ code: 'token-failed', cause });
  });

  it('treats an empty token as token-failed', async () => {
    getToken.mockResolvedValueOnce('');
    await expect(fb.getPushToken()).rejects.toMatchObject({ code: 'token-failed' });
  });

  it('not-configured when env is missing', async () => {
    setEnv({});
    await expect(fb.getPushToken()).rejects.toMatchObject({ code: 'not-configured' });
  });

  it('retries initialisation after a transient failure (the failed promise is not cached)', async () => {
    initializeApp.mockImplementationOnce(() => { throw new Error('boom'); });
    await expect(fb.getPushToken()).rejects.toThrow();
    await expect(fb.getPushToken()).resolves.toBe('fcm-token-123456789');
  });
});

describe('services/firebase — deletePushToken / onForegroundMessage', () => {
  it('deletePushToken returns the SDK result, and false (never throws) on failure', async () => {
    deleteToken.mockResolvedValueOnce(true);
    expect(await fb.deletePushToken()).toBe(true);
    deleteToken.mockRejectedValueOnce(new Error('offline'));
    expect(await fb.deletePushToken()).toBe(false);
  });

  it('onForegroundMessage subscribes through the SDK and returns its unsubscribe', async () => {
    const unsub = vi.fn();
    onMessage.mockReturnValueOnce(unsub);
    const handler = vi.fn();

    const off = await fb.onForegroundMessage(handler);

    expect(onMessage).toHaveBeenCalledWith({ kind: 'messaging' }, handler);
    expect(off).toBe(unsub);
  });
});
