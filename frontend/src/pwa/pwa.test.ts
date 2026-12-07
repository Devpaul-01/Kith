import { describe, it, expect, vi, beforeEach } from 'vitest';
import { usePwaStore, trackRegistration, applyUpdate, promptInstall, registerAppServiceWorker, initPwa, serviceWorkerEnabled, removeLeftoverDevWorker, __resetPwaForTests } from './pwa';

type Listener = (...a: any[]) => void;
function fakeWorker(state = 'installing') {
  const l: Record<string, Listener[]> = {};
  return { state, postMessage: vi.fn(), addEventListener: (t: string, fn: Listener) => (l[t] ||= []).push(fn), emit: (t: string) => (l[t] || []).forEach((f) => f()) } as any;
}
function fakeRegistration({ waiting = null, installing = null }: { waiting?: any; installing?: any } = {}) {
  const l: Record<string, Listener[]> = {};
  return { waiting, installing, update: vi.fn(async () => undefined), addEventListener: (t: string, fn: Listener) => (l[t] ||= []).push(fn), emit: (t: string) => (l[t] || []).forEach((f) => f()) } as any;
}

let swContainer: any;
let reload: ReturnType<typeof vi.fn>;
function setController(has: boolean) { swContainer.controller = has ? {} : null; }

beforeEach(() => {
  __resetPwaForTests();
  const l: Record<string, Listener[]> = {};
  swContainer = {
    controller: {},
    register: vi.fn(),
    addEventListener: (t: string, fn: Listener) => (l[t] ||= []).push(fn),
    emit: (t: string) => (l[t] || []).slice().forEach((f) => f()),
  };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: swContainer });
  reload = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
});

describe('update detection', () => {
  it('a new worker that finishes installing while one is in control => update available', () => {
    const reg = fakeRegistration();
    trackRegistration(reg);
    const incoming = fakeWorker('installing');
    reg.installing = incoming;
    reg.emit('updatefound');
    expect(usePwaStore.getState().updateAvailable).toBe(false); // still installing

    incoming.state = 'installed';
    incoming.emit('statechange');
    expect(usePwaStore.getState().updateAvailable).toBe(true);
  });

  it('the very first install (no controller yet) is NOT an update', () => {
    setController(false);
    const reg = fakeRegistration();
    trackRegistration(reg);
    const incoming = fakeWorker('installing');
    reg.installing = incoming;
    reg.emit('updatefound');
    incoming.state = 'installed';
    incoming.emit('statechange');
    expect(usePwaStore.getState().updateAvailable).toBe(false);
  });

  it('a worker already waiting at page load (update downloaded last visit) is detected', () => {
    trackRegistration(fakeRegistration({ waiting: fakeWorker('installed') }));
    expect(usePwaStore.getState().updateAvailable).toBe(true);
  });

  it('ignores updatefound with nothing installing, and non-final states', () => {
    const reg = fakeRegistration();
    trackRegistration(reg);
    reg.emit('updatefound');
    const incoming = fakeWorker('installing');
    reg.installing = incoming;
    reg.emit('updatefound');
    incoming.state = 'activating';
    incoming.emit('statechange');
    expect(usePwaStore.getState().updateAvailable).toBe(false);
  });
});

describe('applyUpdate', () => {
  it('asks the waiting worker to take over, and reloads only once the new worker controls the page', () => {
    const waiting = fakeWorker('installed');
    trackRegistration(fakeRegistration({ waiting }));

    applyUpdate();
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled(); // not before the swap

    swContainer.emit('controllerchange');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never reloads twice if controllerchange fires repeatedly', () => {
    trackRegistration(fakeRegistration({ waiting: fakeWorker('installed') }));
    applyUpdate();
    swContainer.emit('controllerchange');
    swContainer.emit('controllerchange');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('with no waiting worker it simply reloads', () => {
    applyUpdate();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('registerAppServiceWorker', () => {
  it('registers /sw.js at scope "/" and tracks it', async () => {
    const reg = fakeRegistration();
    swContainer.register.mockResolvedValue(reg);
    expect(await registerAppServiceWorker()).toBe(reg);
    expect(swContainer.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });

  it('checks for an update when the tab becomes visible again', async () => {
    const reg = fakeRegistration();
    swContainer.register.mockResolvedValue(reg);
    await registerAppServiceWorker();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reg.update).toHaveBeenCalled();
  });

  it('a registration failure is swallowed (the app works without a worker)', async () => {
    swContainer.register.mockRejectedValue(new Error('blocked'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await registerAppServiceWorker()).toBeNull();
  });

  it('is a no-op in browsers without service workers', async () => {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
    delete (navigator as any).serviceWorker;
    expect(await registerAppServiceWorker()).toBeNull();
  });
});

describe('install prompt', () => {
  function installEvent(outcome: 'accepted' | 'dismissed') {
    const e: any = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = vi.fn(async () => undefined);
    e.userChoice = Promise.resolve({ outcome, platform: 'web' });
    return e;
  }

  it('captures beforeinstallprompt (and suppresses the browser mini-infobar) for later', () => {
    initPwa();
    const e = installEvent('accepted');
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(usePwaStore.getState().installEvent).toBe(e);
  });

  it('promptInstall shows the dialog, returns the choice, and consumes the single-use event', async () => {
    initPwa();
    const e = installEvent('accepted');
    window.dispatchEvent(e);

    expect(await promptInstall()).toBe('accepted');
    expect(e.prompt).toHaveBeenCalledTimes(1);
    expect(usePwaStore.getState().installEvent).toBeNull();
    expect(await promptInstall()).toBe('unavailable');
  });

  it('reports a dismissal', async () => {
    initPwa();
    window.dispatchEvent(installEvent('dismissed'));
    expect(await promptInstall()).toBe('dismissed');
  });

  it('appinstalled clears the prompt and records installation', () => {
    initPwa();
    window.dispatchEvent(installEvent('accepted'));
    window.dispatchEvent(new Event('appinstalled'));
    expect(usePwaStore.getState()).toMatchObject({ installEvent: null, installed: true });
  });

  it('initPwa is idempotent (no duplicate listeners)', () => {
    initPwa(); initPwa();
    const e = installEvent('accepted');
    const spy = vi.spyOn(e, 'preventDefault');
    window.dispatchEvent(e);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('promptInstall without a captured event is "unavailable" (e.g. iOS, already installed)', async () => {
    expect(await promptInstall()).toBe('unavailable');
  });
});

describe('serviceWorkerEnabled (dev opt-in)', () => {
  it('is on in production builds', () => expect(serviceWorkerEnabled({ PROD: true, MODE: 'production' })).toBe(true));
  it('is OFF in plain development', () => expect(serviceWorkerEnabled({ PROD: false, MODE: 'development' })).toBe(false));
  it('is on for `npm run dev:pwa` (mode "pwa")', () => expect(serviceWorkerEnabled({ PROD: false, MODE: 'pwa' })).toBe(true));
  it('is on when VITE_PWA_DEV=true, and only for exactly that', () => {
    expect(serviceWorkerEnabled({ PROD: false, MODE: 'development', VITE_PWA_DEV: 'true' })).toBe(true);
    expect(serviceWorkerEnabled({ PROD: false, MODE: 'development', VITE_PWA_DEV: 'false' })).toBe(false);
    expect(serviceWorkerEnabled({ PROD: false, MODE: 'development', VITE_PWA_DEV: '' })).toBe(false);
  });
});

describe('removeLeftoverDevWorker', () => {
  const reg = (scriptURL: string | undefined, unregister = vi.fn(async () => true)) => ({ active: scriptURL ? { scriptURL } : null, waiting: null, installing: null, unregister }) as any;
  let cacheNames: string[]; let deleted: string[];
  beforeEach(() => {
    cacheNames = ['kith-precache-dev', 'kith-runtime', 'someone-elses-cache']; deleted = [];
    (globalThis as any).caches = { keys: async () => cacheNames, delete: async (n: string) => { deleted.push(n); return true; } };
  });

  it('unregisters the app-shell worker and deletes only Kith\'s caches', async () => {
    const mine = reg('http://localhost:5173/sw.js');
    (swContainer as any).getRegistrations = async () => [mine];

    expect(await removeLeftoverDevWorker()).toBe(true);
    expect(mine.unregister).toHaveBeenCalledTimes(1);
    expect(deleted.sort()).toEqual(['kith-precache-dev', 'kith-runtime']);
  });

  it('leaves the Firebase messaging worker (and other workers) alone', async () => {
    const fcm = reg('http://localhost:5173/firebase-messaging-sw.js?apiKey=x');
    const other = reg('http://localhost:5173/some-other-sw.js');
    (swContainer as any).getRegistrations = async () => [fcm, other];
    cacheNames = [];

    expect(await removeLeftoverDevWorker()).toBe(false);
    expect(fcm.unregister).not.toHaveBeenCalled();
    expect(other.unregister).not.toHaveBeenCalled();
  });

  it('is a no-op without service worker support', async () => {
    delete (navigator as any).serviceWorker;
    expect(await removeLeftoverDevWorker()).toBe(false);
  });
});
