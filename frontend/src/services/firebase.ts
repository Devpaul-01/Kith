// services/firebase.ts
//
// Firebase Cloud Messaging (web push) client.
//
// Design rules:
//  * The Firebase SDK is loaded lazily, so it never lands in the main bundle
//    for users who don't use push.
//  * Asking for notification permission is its own function and is only ever
//    called from a user gesture (see usePushNotifications). Nothing else in
//    this module can trigger a prompt: the SDK's getToken() will itself call
//    Notification.requestPermission() when permission is 'default', so
//    getPushToken() refuses to run unless permission is already 'granted'.
//  * The messaging worker is registered with the FCM default scope
//    (/firebase-cloud-messaging-push-scope), which keeps it from competing
//    with the PWA app-shell worker for control of "/". Its Firebase config
//    is passed as query params (public values; see src/sw).

import type { FirebaseApp } from 'firebase/app';
import type { Messaging, MessagePayload } from 'firebase/messaging';

export const FCM_SW_PATH = '/firebase-messaging-sw.js';
export const FCM_SW_SCOPE = '/firebase-cloud-messaging-push-scope';

export type PushSupport =
  | 'supported'
  | 'unsupported'           // browser can't do web push
  | 'ios-install-required'  // iOS/iPadOS only delivers web push to an installed (Home Screen) app
  | 'not-configured';       // VITE_FIREBASE_* not provided for this deployment

export type PushPermission = NotificationPermission | 'unsupported';

export type PushErrorCode =
  | 'unsupported'
  | 'not-configured'
  | 'permission-required'
  | 'sw-registration-failed'
  | 'token-failed';

export class PushError extends Error {
  code: PushErrorCode;
  constructor(code: PushErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'PushError';
    this.code = code;
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
  }
}

// ── config ────────────────────────────────────────────────────────

function readConfig() {
  const env = import.meta.env;
  return {
    apiKey: env.VITE_FIREBASE_API_KEY as string | undefined,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
    projectId: env.VITE_FIREBASE_PROJECT_ID as string | undefined,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
    appId: env.VITE_FIREBASE_APP_ID as string | undefined,
  };
}

function vapidKey(): string | undefined {
  return import.meta.env.VITE_FIREBASE_VAPID_KEY as string | undefined;
}

/** True when this deployment has the Firebase web config + VAPID key. */
export function isFirebaseConfigured(): boolean {
  const c = readConfig();
  return Boolean(c.apiKey && c.projectId && c.messagingSenderId && c.appId && vapidKey());
}

/** The worker URL, carrying the (public) Firebase config as query params. */
export function messagingWorkerUrl(): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(readConfig())) {
    if (value) params.set(key, value);
  }
  return `${FCM_SW_PATH}?${params.toString()}`;
}

// ── capability / permission ───────────────────────────────────────

export function isIosDevice(): boolean {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS 13+ identifies as a Mac but is touch-capable.
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

/** Running as an installed app (Home Screen / standalone window). */
export function isStandalone(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export async function getPushSupport(): Promise<PushSupport> {
  if (!isFirebaseConfigured()) return 'not-configured';
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'unsupported';

  // iOS Safari only exposes web push to installed web apps (16.4+); say so
  // instead of a generic "unsupported" so the user knows what to do.
  if (isIosDevice() && !isStandalone()) return 'ios-install-required';

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const { isSupported } = await import('firebase/messaging');
    return (await isSupported()) ? 'supported' : 'unsupported';
  } catch {
    return 'unsupported';
  }
}

export function getPermission(): PushPermission {
  return typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';
}

/**
 * Shows the browser's permission prompt. MUST be called directly from a user
 * gesture (a click handler); browsers ignore or auto-deny prompts that aren't.
 */
export async function requestPermission(): Promise<NotificationPermission> {
  if (!('Notification' in window)) throw new PushError('unsupported', 'This browser does not support notifications.');
  return Notification.requestPermission();
}

// ── firebase app / messaging (lazy, memoised) ─────────────────────

let messagingPromise: Promise<Messaging> | null = null;

async function getMessagingInstance(): Promise<Messaging> {
  if (!isFirebaseConfigured()) throw new PushError('not-configured', 'Push notifications are not configured for this deployment.');
  if (!messagingPromise) {
    messagingPromise = (async () => {
      const [{ initializeApp, getApps }, { getMessaging }] = await Promise.all([
        import('firebase/app'),
        import('firebase/messaging'),
      ]);
      const app: FirebaseApp = getApps()[0] ?? initializeApp(readConfig() as Record<string, string>);
      return getMessaging(app);
    })().catch((err) => { messagingPromise = null; throw err; });
  }
  return messagingPromise;
}

/** Resolves once the registration has an active worker (getToken needs one). */
function waitForActive(registration: ServiceWorkerRegistration, timeoutMs = 10_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (registration.active) return resolve();
    const incoming = registration.installing || registration.waiting;
    if (!incoming) return reject(new Error('No incoming service worker found.'));

    const timer = setTimeout(() => reject(new Error(`Service worker not active after ${timeoutMs} ms`)), timeoutMs);
    incoming.addEventListener('statechange', function onChange() {
      if (incoming.state === 'activated') {
        clearTimeout(timer);
        incoming.removeEventListener('statechange', onChange);
        resolve();
      } else if (incoming.state === 'redundant') {
        clearTimeout(timer);
        reject(new Error('Service worker became redundant during install.'));
      }
    });
  });
}

async function registerMessagingWorker(): Promise<ServiceWorkerRegistration> {
  try {
    const registration = await navigator.serviceWorker.register(messagingWorkerUrl(), { scope: FCM_SW_SCOPE });
    registration.update().catch(() => { /* best effort; picks up a new worker build */ });
    await waitForActive(registration);
    return registration;
  } catch (err) {
    throw new PushError('sw-registration-failed', 'Could not start the notification service worker.', { cause: err });
  }
}

// ── token ─────────────────────────────────────────────────────────

/**
 * Returns this device's current FCM token (creating or refreshing it as the
 * SDK sees fit). Never prompts: throws 'permission-required' unless
 * notification permission is already 'granted'.
 */
export async function getPushToken(): Promise<string> {
  if (getPermission() !== 'granted') {
    throw new PushError('permission-required', 'Notification permission has not been granted.');
  }
  const messaging = await getMessagingInstance();
  const registration = await registerMessagingWorker();
  try {
    const { getToken } = await import('firebase/messaging');
    const token = await getToken(messaging, { vapidKey: vapidKey(), serviceWorkerRegistration: registration });
    if (!token) throw new Error('FCM returned an empty token.');
    return token;
  } catch (err) {
    throw new PushError('token-failed', 'Could not get a push token from Firebase.', { cause: err });
  }
}

/** Revokes this device's FCM token (so Firebase stops delivering to it). Best effort. */
export async function deletePushToken(): Promise<boolean> {
  try {
    const messaging = await getMessagingInstance();
    const { deleteToken } = await import('firebase/messaging');
    return await deleteToken(messaging);
  } catch {
    return false;
  }
}

// ── foreground messages ───────────────────────────────────────────

/**
 * Subscribes to pushes that arrive while a Kith window is visible. FCM does
 * not show an OS notification in that case; the caller decides how to
 * surface it. Resolves to an unsubscribe function.
 */
export async function onForegroundMessage(handler: (payload: MessagePayload) => void): Promise<() => void> {
  const messaging = await getMessagingInstance();
  const { onMessage } = await import('firebase/messaging');
  return onMessage(messaging, handler);
}

/** Test seam: forget the memoised Firebase instance. */
export function __resetFirebaseForTests(): void {
  messagingPromise = null;
}
