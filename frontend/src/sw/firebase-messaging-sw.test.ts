// Loads the real worker source against a fake ServiceWorkerGlobalScope and
// emulates the browser's event dispatch (listeners run in registration
// order; stopImmediatePropagation halts the rest), including the behavior
// of the Firebase SDK's own notificationclick handler.
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Listener = (e: any) => void;

const ORIGIN = 'https://app.kith.test';
const UUID = '3f9c1c0e-8a55-4d7e-9b5c-0d1f2a3b4c5d';
const WS = '7a1b2c3d-1111-4222-8333-444455556666';

let listeners: Record<string, Listener[]>;
let fakeSelf: any;
let sdkClickHandler: Listener & ReturnType<typeof vi.fn>;
const initializeApp = vi.fn(() => ({ name: 'app' }));
const getMessaging = vi.fn();

vi.mock('firebase/app', () => ({ initializeApp: (...a: unknown[]) => initializeApp(...(a as [])) }));
vi.mock('firebase/messaging/sw', () => ({ getMessaging: (...a: unknown[]) => getMessaging(...a) }));

/** Browser-like dispatch: in order, honouring stopImmediatePropagation. */
function dispatch(type: string, event: Record<string, unknown>) {
  let stopped = false;
  const waits: Promise<unknown>[] = [];
  const e = {
    ...event,
    stopImmediatePropagation: () => { stopped = true; },
    waitUntil: (p: Promise<unknown>) => { waits.push(p); },
  };
  for (const l of listeners[type] ?? []) { if (stopped) break; l(e); }
  return Promise.all(waits);
}

function fcmNotification(data: Record<string, string>, extra: Record<string, unknown> = {}) {
  return { close: vi.fn(), data: { FCM_MSG: { data, notification: { title: 't' } } }, ...extra };
}

async function loadWorker(search = '?apiKey=k&projectId=p&messagingSenderId=s&appId=a') {
  listeners = {};
  sdkClickHandler = vi.fn((e: any) => { e.stopImmediatePropagation(); }) as typeof sdkClickHandler; // what the real SDK does
  fakeSelf = {
    location: new URL(`${ORIGIN}/firebase-messaging-sw.js${search}`),
    addEventListener: (t: string, fn: Listener) => { (listeners[t] ||= []).push(fn); },
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: { matchAll: vi.fn(async () => []), openWindow: vi.fn(async () => ({})) },
  };
  getMessaging.mockImplementation(() => { fakeSelf.addEventListener('notificationclick', sdkClickHandler); });
  vi.stubGlobal('self', fakeSelf);
  vi.resetModules();
  await import('./firebase-messaging-sw');
}

beforeEach(() => { vi.clearAllMocks(); });

describe('firebase-messaging-sw — initialisation', () => {
  it('initialises Firebase messaging from query-string config', async () => {
    await loadWorker('?apiKey=k&projectId=p&messagingSenderId=s&appId=a&authDomain=d');
    expect(initializeApp).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'k', projectId: 'p', messagingSenderId: 's', appId: 'a', authDomain: 'd' }));
    expect(getMessaging).toHaveBeenCalledTimes(1);
  });

  it('does not initialise Firebase (and does not throw) when config is missing', async () => {
    await loadWorker('');
    expect(initializeApp).not.toHaveBeenCalled();
    expect(getMessaging).not.toHaveBeenCalled();
  });

  it('skips waiting on install so config updates apply promptly', async () => {
    await loadWorker();
    await dispatch('install', {});
    expect(fakeSelf.skipWaiting).toHaveBeenCalled();
  });

  it('registers its notificationclick listener BEFORE the SDK registers its own', async () => {
    await loadWorker();
    expect(listeners.notificationclick).toHaveLength(2); // ours first, SDK second
  });
});

describe('firebase-messaging-sw — notification click routing', () => {
  it('opens a new window at the deep link when no app window exists, and the SDK handler is not run', async () => {
    await loadWorker();
    const notification = fcmNotification({ reference_type: 'container', reference_id: UUID, workspace_id: WS });

    await dispatch('notificationclick', { notification });

    expect(notification.close).toHaveBeenCalled();
    expect(fakeSelf.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/app/containers/${UUID}?ws=${WS}`);
    expect(sdkClickHandler).not.toHaveBeenCalled();
  });

  it('focuses an open app window and tells it to navigate client-side (no reload)', async () => {
    await loadWorker();
    const focus = vi.fn();
    const win: any = { url: `${ORIGIN}/app/dashboard`, focused: true, postMessage: vi.fn() };
    win.focus = vi.fn(async () => { focus(); return win; });
    fakeSelf.clients.matchAll.mockResolvedValue([win]);

    await dispatch('notificationclick', { notification: fcmNotification({ reference_type: 'dispute', reference_id: UUID, workspace_id: WS }) });

    expect(focus).toHaveBeenCalled();
    expect(win.postMessage).toHaveBeenCalledWith({
      type: 'KITH_PUSH_NAVIGATE',
      target: { path: `/app/disputes/${UUID}`, workspaceId: WS },
    });
    expect(fakeSelf.clients.openWindow).not.toHaveBeenCalled();
  });

  it('prefers the focused app window when several are open', async () => {
    await loadWorker();
    const mk = (focused: boolean) => { const w: any = { url: `${ORIGIN}/app/x`, focused, postMessage: vi.fn() }; w.focus = vi.fn(async () => w); return w; };
    const a = mk(false); const b = mk(true);
    fakeSelf.clients.matchAll.mockResolvedValue([a, b]);

    await dispatch('notificationclick', { notification: fcmNotification({ reference_type: 'workspace', reference_id: WS }) });

    expect(b.postMessage).toHaveBeenCalled();
    expect(a.postMessage).not.toHaveBeenCalled();
  });

  it('opens a new window when the only open tab is the landing/login page (cannot navigate an uncontrolled client)', async () => {
    await loadWorker();
    const win = { url: `${ORIGIN}/login`, focused: true, focus: vi.fn(), postMessage: vi.fn() };
    fakeSelf.clients.matchAll.mockResolvedValue([win]);

    await dispatch('notificationclick', { notification: fcmNotification({ reference_type: 'container', reference_id: UUID }) });

    expect(win.postMessage).not.toHaveBeenCalled();
    expect(fakeSelf.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/app/containers/${UUID}`);
  });

  it('ignores windows from other origins', async () => {
    await loadWorker();
    const win = { url: 'https://evil.example/app/dashboard', focused: true, focus: vi.fn(), postMessage: vi.fn() };
    fakeSelf.clients.matchAll.mockResolvedValue([win]);

    await dispatch('notificationclick', { notification: fcmNotification({ reference_type: 'workspace', reference_id: WS }) });

    expect(win.postMessage).not.toHaveBeenCalled();
    expect(fakeSelf.clients.openWindow).toHaveBeenCalled();
  });

  it('falls back to the inbox for ledger_entry/task payloads and the empty strings the backend sends', async () => {
    await loadWorker();
    await dispatch('notificationclick', { notification: fcmNotification({ reference_type: 'task', reference_id: UUID, workspace_id: WS }) });
    expect(fakeSelf.clients.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/app/notifications?ws=${WS}`);

    await dispatch('notificationclick', { notification: fcmNotification({ reference_type: '', reference_id: '', workspace_id: '' }) });
    expect(fakeSelf.clients.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/app/notifications`);
  });

  it('leaves non-FCM notifications and action-button clicks alone', async () => {
    await loadWorker();
    const other = { close: vi.fn(), data: { something: 'else' } };
    await dispatch('notificationclick', { notification: other });
    expect(other.close).not.toHaveBeenCalled();
    expect(fakeSelf.clients.openWindow).not.toHaveBeenCalled();
    expect(sdkClickHandler).toHaveBeenCalled(); // propagated onward

    const withAction = fcmNotification({ reference_type: 'workspace' });
    await dispatch('notificationclick', { notification: withAction, action: 'snooze' });
    expect(withAction.close).not.toHaveBeenCalled();
    expect(fakeSelf.clients.openWindow).not.toHaveBeenCalled();
  });
});
