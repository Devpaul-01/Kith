import { useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { KEYS } from '@/constants/queryKeys';
import { getPermission, onForegroundMessage } from '@/services/firebase';
import { syncDeviceToken } from '@/services/pushDevice';
import { readRegistrationFor } from '@/services/pushRegistration';
import { isPushNavigateMessage, resolvePushTarget, type PushTarget, type PushData } from '@/pwa/pushRoute';

/**
 * Everything push needs while the app is running (mounted once, in the
 * signed-in layout):
 *  1. silently keeps this device's token current (rotation / expiry);
 *  2. shows an in-app alert for pushes that arrive while Kith is visible
 *     (FCM deliberately shows no OS notification then);
 *  3. follows the service worker's "open this notification" message.
 * It never asks for permission.
 */
export function usePushLifecycle(): void {
  const dbUser = useAuthStore((s) => s.dbUser);
  const memberships = useAuthStore((s) => s.memberships);
  const setActive = useWorkspaceStore((s) => s.setActive);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const userId = dbUser?.id;
  const accountPush = !!dbUser?.push_enabled;

  const goTo = useCallback((target: PushTarget) => {
    // Switch workspace first, but only to one the user actually belongs to.
    if (target.workspaceId && memberships.some((m) => m.workspace_id === target.workspaceId)) {
      setActive(target.workspaceId);
    }
    navigate(target.path);
  }, [memberships, setActive, navigate]);

  // 1. token rotation / expiry
  useEffect(() => {
    if (userId) void syncDeviceToken(userId, accountPush);
  }, [userId, accountPush]);

  // 3. notification click from a background/closed state
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (isPushNavigateMessage(event.data)) goTo(event.data.target);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [goTo]);

  // 2. foreground pushes: only for a device that actually registered
  useEffect(() => {
    if (!userId || !accountPush || !readRegistrationFor(userId) || getPermission() !== 'granted') return;

    let unsubscribe: (() => void) | undefined;
    let cancelled = false;

    onForegroundMessage((payload) => {
      // A push can be for any workspace the user belongs to; refresh them all.
      qc.invalidateQueries({ queryKey: KEYS.notificationsRoot() });

      const title = payload.notification?.title;
      const body = payload.notification?.body;
      if (!title && !body) return;
      const target = resolvePushTarget(payload.data as PushData | undefined);

      toast.custom((t) => (
        <button
          type="button"
          onClick={() => { toast.dismiss(t.id); goTo(target); }}
          className={`max-w-sm w-full text-left bg-white border border-border shadow-lg rounded-xl px-4 py-3 transition-opacity ${t.visible ? 'opacity-100' : 'opacity-0'}`}
        >
          {title && <p className="text-sm font-semibold text-text-primary">{title}</p>}
          {body && <p className="text-xs text-text-secondary mt-0.5">{body}</p>}
        </button>
      ), { duration: 6000 });
    })
      .then((off) => { if (cancelled) off(); else unsubscribe = off; })
      .catch(() => { /* Firebase unavailable: pushes still arrive as OS notifications when hidden */ });

    return () => { cancelled = true; unsubscribe?.(); };
  }, [userId, accountPush, qc, goTo]);
}
