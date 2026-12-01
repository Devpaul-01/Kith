import type { PushState } from '@/hooks/usePushNotifications';

export interface PushToggleView {
  /** Secondary line under "Push notifications". */
  description: string;
  /** Extra caution/guidance shown below, if any. */
  note?: string;
  noteTone?: 'info' | 'warning';
  /** Whether the switch is interactive. */
  interactive: boolean;
  /** Switch position. */
  checked: boolean;
}

const ONE_DEVICE_NOTE = 'Alerts go to one device at a time. Turning this on here moves them from any other device.';

/** Pure mapping from push state to what the settings row shows. */
export function describePushState(s: Pick<PushState, 'support' | 'permission' | 'enabled' | 'enabledOnAnotherDevice' | 'error'>): PushToggleView {
  switch (s.support) {
    case 'checking':
      return { description: 'Checking this device…', interactive: false, checked: false };
    case 'not-configured':
      return { description: 'Push notifications aren’t set up for this deployment yet.', interactive: false, checked: false };
    case 'unsupported':
      return {
        description: 'This browser can’t receive push notifications.',
        note: 'Try an up-to-date Chrome, Edge, Firefox, or Safari. Private browsing windows often block them too.',
        noteTone: 'info', interactive: false, checked: false,
      };
    case 'ios-install-required':
      return {
        description: 'On iPhone and iPad, install Kith first.',
        note: 'Tap Share, then “Add to Home Screen”, and open Kith from your Home Screen to turn notifications on.',
        noteTone: 'info', interactive: false, checked: false,
      };
  }

  // support === 'supported'
  if (s.permission === 'denied') {
    return {
      description: 'Blocked in your browser settings.',
      note: s.error ?? 'Allow notifications for Kith in your browser’s site settings, then come back and turn this on.',
      noteTone: 'warning', interactive: false, checked: false,
    };
  }
  if (s.enabled) {
    return { description: 'On for this device.', note: s.error ?? undefined, noteTone: s.error ? 'warning' : undefined, interactive: true, checked: true };
  }
  if (s.enabledOnAnotherDevice) {
    return {
      description: 'On for another device. Turn on to receive alerts here instead.',
      note: s.error ?? ONE_DEVICE_NOTE, noteTone: s.error ? 'warning' : 'info', interactive: true, checked: false,
    };
  }
  return {
    description: 'Get alerts on this device, even when Kith is closed.',
    note: s.error ?? undefined, noteTone: s.error ? 'warning' : undefined, interactive: true, checked: false,
  };
}
