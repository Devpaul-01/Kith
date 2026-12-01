/// <reference lib="webworker" />
// sw/firebase-messaging-sw.ts
//
// Firebase Cloud Messaging service worker. Built to
// /firebase-messaging-sw.js by vite.sw-plugin.ts and registered by
// src/services/firebase.ts with the FCM default scope
// (/firebase-cloud-messaging-push-scope), so it coexists with the PWA
// app-shell worker (/sw.js, scope "/") instead of fighting it for control.
//
// What the SDK already does for us (verified in @firebase/messaging's SW
// build): when a push carries a `notification` payload (the backend's
// does) and no Kith window is visible, the SDK shows the OS notification;
// when a window IS visible it skips the OS notification and forwards the
// message to the page's onMessage(), which shows an in-app alert.
//
// What it does NOT do: route the click. Its own notificationclick handler
// closes the notification and then does nothing when the payload has no
// fcmOptions.link (the backend sends none). So we handle the click here.

import { initializeApp } from 'firebase/app';
import { getMessaging } from 'firebase/messaging/sw';
import { resolvePushTarget, toPushUrl, PUSH_NAVIGATE_MESSAGE, type PushData, type PushTarget } from '../pwa/pushRoute';

declare const self: ServiceWorkerGlobalScope;

// Take over immediately on update so a config change (e.g. rotated
// sender id) applies without waiting for every tab to close. This worker
// only handles push, so there is no page-state risk in doing so.
self.addEventListener('install', () => { void self.skipWaiting(); });

// IMPORTANT: this listener must be registered BEFORE getMessaging() below.
// The SDK registers its own notificationclick handler inside getMessaging();
// it calls event.stopImmediatePropagation() synchronously, which would
// prevent any listener registered after it from ever running.
self.addEventListener('notificationclick', (event) => {
  const fcm = (event.notification.data as { FCM_MSG?: { data?: PushData } } | null)?.FCM_MSG;
  if (!fcm) return;   // not an FCM notification: not ours
  if (event.action) return; // an action button: leave to whoever defined it

  event.stopImmediatePropagation(); // don't also run the SDK's handler
  event.notification.close();
  event.waitUntil(openTarget(resolvePushTarget(fcm.data)));
});

async function openTarget(target: PushTarget): Promise<void> {
  const origin = self.location.origin;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

  // Reuse a window that is already inside the app (prefer the focused one).
  // The page listens for PUSH_NAVIGATE_MESSAGE and navigates client-side,
  // so no reload and no lost state.
  const inApp = windows
    .filter((c) => c.url.startsWith(origin) && new URL(c.url).pathname.startsWith('/app/'))
    .sort((a, b) => Number(b.focused) - Number(a.focused));

  if (inApp.length > 0) {
    const client = await inApp[0].focus();
    client.postMessage({ type: PUSH_NAVIGATE_MESSAGE, target });
    return;
  }

  // No app window (closed, or on the landing/login page): open one. The
  // workspace rides along as ?ws=, consumed on boot by the app.
  await self.clients.openWindow(new URL(toPushUrl(target), origin).href);
}

// Firebase web config arrives as query params on this script's URL (set
// by the page at registration). The config is public by design, and this
// keeps the worker a static, build-independent file.
const q = new URL(self.location.href).searchParams;
const apiKey = q.get('apiKey');
const projectId = q.get('projectId');
const messagingSenderId = q.get('messagingSenderId');
const appId = q.get('appId');

if (apiKey && projectId && messagingSenderId && appId) {
  getMessaging(initializeApp({
    apiKey,
    projectId,
    messagingSenderId,
    appId,
    authDomain: q.get('authDomain') ?? undefined,
    storageBucket: q.get('storageBucket') ?? undefined,
  }));
}
