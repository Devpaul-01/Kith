import { useCallback, useEffect, useState } from 'react';
import { useAuthStore } from '@/store/authStore';
import { getPermission, getPushSupport, PushError, type PushPermission, type PushSupport } from '@/services/firebase';
import { enableOnThisDevice, disableOnThisDevice } from '@/services/pushDevice';
import { readRegistrationFor } from '@/services/pushRegistration';
import showToast from '@/lib/toast';
import type { User } from '@/types/models';

export interface PushState {
  /** 'checking' until the (async) capability probe finishes. */
  support: PushSupport | 'checking';
  /** Browser notification permission for this site. */
  permission: PushPermission;
  /** Push is on for the account AND this device is the one registered. */
  enabled: boolean;
  /** Push is on for the account, but another device holds the registration. */
  enabledOnAnotherDevice: boolean;
  busy: boolean;
  /** Inline message for the last failed/declined attempt; cleared on the next attempt. */
  error: string | null;
  /** Call from a click handler only: this is what shows the browser permission prompt. */
  enable: () => Promise<void>;
  disable: () => Promise<void>;
}

export const PUSH_BLOCKED_MESSAGE =
  'Notifications are blocked for Kith in your browser. Allow them in your browser’s site settings, then try again.';
export const PUSH_DISMISSED_MESSAGE =
  'Notification permission wasn’t granted. You can try again any time.';
const PUSH_SETUP_FAILED_MESSAGE =
  'Couldn’t set up notifications on this device. Please try again in a moment.';
const PUSH_NETWORK_FAILED_MESSAGE =
  'Couldn’t update push notifications. Check your connection and try again.';

export function usePushNotifications(): PushState {
  const dbUser = useAuthStore((s) => s.dbUser);
  const memberships = useAuthStore((s) => s.memberships);
  const setDbUser = useAuthStore((s) => s.setDbUser);

  const [support, setSupport] = useState<PushSupport | 'checking'>('checking');
  const [permission, setPermission] = useState<PushPermission>(() => getPermission());
  const [registered, setRegistered] = useState<boolean>(() => !!(dbUser && readRegistrationFor(dbUser.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const userId = dbUser?.id;

  useEffect(() => {
    let cancelled = false;
    getPushSupport().then((s) => { if (!cancelled) setSupport(s); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => { setRegistered(!!(userId && readRegistrationFor(userId))); }, [userId]);

  // The user can change the permission in browser settings at any time.
  // Re-read it when they come back to the tab, and live where the
  // Permissions API reports changes.
  useEffect(() => {
    const refresh = () => setPermission(getPermission());
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);

    let status: PermissionStatus | undefined;
    navigator.permissions?.query({ name: 'notifications' as PermissionName })
      .then((s) => { status = s; s.addEventListener('change', refresh); })
      .catch(() => { /* not supported (e.g. some Safari versions) */ });

    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      status?.removeEventListener('change', refresh);
    };
  }, []);

  const setAccountPush = useCallback((value: boolean) => {
    if (dbUser) setDbUser({ ...dbUser, push_enabled: value } as User, memberships);
  }, [dbUser, memberships, setDbUser]);

  const enable = useCallback(async () => {
    if (!dbUser || busy) return;
    setError(null);
    setBusy(true);
    try {
      const result = await enableOnThisDevice(dbUser.id);
      setPermission(getPermission());
      if (result.status === 'enabled') {
        setRegistered(true);
        setAccountPush(true);
        showToast.success('Push notifications are on for this device');
      } else {
        setError(result.status === 'denied' ? PUSH_BLOCKED_MESSAGE : PUSH_DISMISSED_MESSAGE);
      }
    } catch (err) {
      setError(err instanceof PushError ? PUSH_SETUP_FAILED_MESSAGE : PUSH_NETWORK_FAILED_MESSAGE);
    } finally {
      setBusy(false);
    }
  }, [dbUser, busy, setAccountPush]);

  const disable = useCallback(async () => {
    if (!dbUser || busy) return;
    setError(null);
    setBusy(true);
    try {
      await disableOnThisDevice();
      setRegistered(false);
      setAccountPush(false);
      showToast.success('Push notifications are off');
    } catch {
      setError(PUSH_NETWORK_FAILED_MESSAGE);
    } finally {
      setBusy(false);
    }
  }, [dbUser, busy, setAccountPush]);

  const accountOn = !!dbUser?.push_enabled;
  const enabled = accountOn && registered && permission === 'granted' && support === 'supported';
  const enabledOnAnotherDevice = accountOn && !registered;

  return { support, permission, enabled, enabledOnAnotherDevice, busy, error, enable, disable };
}
