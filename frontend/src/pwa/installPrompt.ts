// pwa/installPrompt.ts - decides whether/how to offer "Install Kith".

const DISMISSED_KEY = 'kith.pwa.installDismissedAt';
export const DISMISS_FOR_MS = 30 * 24 * 60 * 60 * 1000;

export type InstallOffer = 'native' | 'ios' | null;

export interface InstallContext {
  /** Already running as an installed app. */
  standalone: boolean;
  /** `appinstalled` fired this session. */
  installed: boolean;
  /** The browser handed us a deferred install prompt (Chromium). */
  hasNativePrompt: boolean;
  /** iPhone/iPad: no install API, the user must use Share → Add to Home Screen. */
  ios: boolean;
  dismissedAt: number | null;
  now: number;
}

/**
 * - 'native': show our own Install button wired to the browser prompt
 * - 'ios':    show Add-to-Home-Screen instructions
 * - null:     show nothing (installed, dismissed recently, or unsupported)
 */
export function installOffer(c: InstallContext): InstallOffer {
  if (c.standalone || c.installed) return null;
  if (c.dismissedAt !== null && c.now - c.dismissedAt < DISMISS_FOR_MS) return null;
  if (c.hasNativePrompt) return 'native';
  if (c.ios) return 'ios';
  return null;
}

export function readDismissedAt(): number | null {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

export function writeDismissedAt(now: number = Date.now()): void {
  try { localStorage.setItem(DISMISSED_KEY, String(now)); } catch { /* private mode */ }
}
