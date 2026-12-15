import { usePwaStore, promptInstall } from '@/pwa/pwa';
import { installOffer, type InstallOffer } from '@/pwa/installPrompt';
import { isIosDevice, isStandalone } from '@/services/firebase';

export interface InstallOfferState {
  /** How Kith can be installed here right now, or null when it can't or already is. */
  kind: InstallOffer;
  /** Shows the browser's install dialog (Chromium). */
  install: typeof promptInstall;
}

/**
 * Whether to offer "Install app" on this device. Unlike the dismissible banner
 * (PwaPrompts), this ignores earlier "Not now" taps: it drives a small, always
 * available button, so people who dismissed the banner can still install later.
 */
export function useInstallOffer(): InstallOfferState {
  const installEvent = usePwaStore((s) => s.installEvent);
  const installed = usePwaStore((s) => s.installed);

  const kind = installOffer({
    standalone: isStandalone(),
    installed,
    hasNativePrompt: !!installEvent,
    ios: isIosDevice(),
    dismissedAt: null,
    now: Date.now(),
  });

  return { kind, install: promptInstall };
}
