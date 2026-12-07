// pwa/pwa.ts
//
// Registers the app-shell worker, surfaces "a new version is ready", and
// captures the browser's install prompt. UI reads the store; nothing here
// renders.
//
// Update policy: a new worker installs in the background and WAITS. We tell
// the user and only swap (and reload) when they accept, so a deploy never
// replaces code under someone mid-form. Browsers re-check sw.js on each
// navigation; we also check when the tab regains focus and hourly, since an
// installed app can stay open for days.
//
// The Firebase messaging worker is registered separately (services/firebase.ts)
// at a different scope, so the two never contend for control of "/".

import { create } from 'zustand';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface PwaState {
  updateAvailable: boolean;
  /** Set when the browser says Kith is installable and we deferred its prompt. */
  installEvent: BeforeInstallPromptEvent | null;
  installed: boolean;
}

export const usePwaStore = create<PwaState>(() => ({
  updateAvailable: false,
  installEvent: null,
  installed: false,
}));

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

let waitingWorker: ServiceWorker | null = null;
let reloading = false;

function markUpdateReady(worker: ServiceWorker) {
  waitingWorker = worker;
  usePwaStore.setState({ updateAvailable: true });
}

/** Watches a registration for a new worker that is ready and has something to replace. */
export function trackRegistration(registration: ServiceWorkerRegistration): void {
  // `controller` is null on the very first install; that is not an "update".
  if (registration.waiting && navigator.serviceWorker.controller) markUpdateReady(registration.waiting);

  registration.addEventListener('updatefound', () => {
    const incoming = registration.installing;
    if (!incoming) return;
    incoming.addEventListener('statechange', () => {
      if (incoming.state === 'installed' && navigator.serviceWorker.controller) markUpdateReady(incoming);
    });
  });
}

/** Activates the waiting worker and reloads onto the new version once it takes control. */
export function applyUpdate(): void {
  if (!waitingWorker) { window.location.reload(); return; }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return; // controllerchange can fire more than once
    reloading = true;
    window.location.reload();
  });
  waitingWorker.postMessage({ type: 'SKIP_WAITING' });
}

export async function registerAppServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    trackRegistration(registration);

    const check = () => { registration.update().catch(() => { /* offline: try again later */ }); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, UPDATE_CHECK_INTERVAL_MS);
    return registration;
  } catch (err) {
    console.warn('[Kith] Service worker registration failed:', err);
    return null;
  }
}

/** Shows the browser's install dialog (Chromium). Resolves to the user's choice. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = usePwaStore.getState().installEvent;
  if (!event) return 'unavailable';
  // The event is single-use whatever the outcome.
  usePwaStore.setState({ installEvent: null });
  await event.prompt();
  const { outcome } = await event.userChoice;
  return outcome;
}

let initialised = false;

/**
 * Whether to register the app-shell worker: always in production builds, and in
 * development only on request (`npm run dev:pwa`, or VITE_PWA_DEV=true). It is not
 * on by default in dev because a registered worker outlives the dev server and
 * would linger in the browser under localhost:<port> for whatever runs there next.
 */
export function serviceWorkerEnabled(env: { PROD?: boolean; MODE?: string; VITE_PWA_DEV?: string } = import.meta.env): boolean {
  return !!env.PROD || env.MODE === 'pwa' || env.VITE_PWA_DEV === 'true';
}

/**
 * Dev-only hygiene for plain `npm run dev`: remove a Kith app-shell worker (and its
 * caches) left behind by an earlier `dev:pwa` session, so it can't serve stale files.
 * Leaves the Firebase messaging worker alone; that one is intentionally active in dev.
 */
export async function removeLeftoverDevWorker(): Promise<boolean> {
  if (!('serviceWorker' in navigator)) return false;
  let removed = false;
  const registrations = await navigator.serviceWorker.getRegistrations();
  for (const r of registrations) {
    const script = (r.active ?? r.waiting ?? r.installing)?.scriptURL;
    if (script && new URL(script).pathname === '/sw.js') { await r.unregister(); removed = true; }
  }
  if (typeof caches !== 'undefined') {
    for (const name of await caches.keys()) {
      if (name.startsWith('kith-precache-') || name === 'kith-runtime') { await caches.delete(name); removed = true; }
    }
  }
  return removed;
}

function onBeforeInstallPrompt(e: Event) {
  e.preventDefault(); // hold it so the app can offer install at a sensible moment
  usePwaStore.setState({ installEvent: e as BeforeInstallPromptEvent });
}
function onAppInstalled() {
  usePwaStore.setState({ installEvent: null, installed: true });
}

/**
 * Call once, as early as possible: `beforeinstallprompt` can fire before React
 * mounts, and is lost if nobody is listening. The service worker is registered in
 * production builds, and in dev only when asked for (see serviceWorkerEnabled).
 */
export function initPwa(): void {
  if (initialised || typeof window === 'undefined') return;
  initialised = true;

  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  window.addEventListener('appinstalled', onAppInstalled);

  if (serviceWorkerEnabled()) {
    if (document.readyState === 'complete') void registerAppServiceWorker();
    else window.addEventListener('load', () => { void registerAppServiceWorker(); }, { once: true });
  } else if (import.meta.env.DEV) {
    void removeLeftoverDevWorker().catch(() => { /* best effort */ });
  }
}

/** Test seam. */
export function __resetPwaForTests(): void {
  window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  window.removeEventListener('appinstalled', onAppInstalled);
  waitingWorker = null;
  reloading = false;
  initialised = false;
  usePwaStore.setState({ updateAvailable: false, installEvent: null, installed: false });
}
