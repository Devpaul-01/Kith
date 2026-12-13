import { useState } from 'react';
import { usePwaStore, applyUpdate, promptInstall } from '@/pwa/pwa';
import { installOffer, readDismissedAt, writeDismissedAt } from '@/pwa/installPrompt';
import { isIosDevice, isStandalone } from '@/services/firebase';
import { Button } from '@/components/ui/Button';

// Compact on phones (buttons sit beside the text) so the banner doesn't cover page content.
const card = 'pointer-events-auto w-full max-w-md rounded-xl border border-border bg-white shadow-lg px-3 py-2 sm:px-4 sm:py-3';
const row = 'flex items-center gap-3 sm:block';
const actions = 'flex gap-2 shrink-0 sm:mt-3';

/**
 * Bottom-of-screen notices for the installed-app experience: "new version
 * ready" and "install Kith". Neither appears unprompted in the middle of a
 * task: the update waits for a tap, and install is dismissible for 30 days.
 */
export function PwaPrompts() {
  const updateAvailable = usePwaStore((s) => s.updateAvailable);
  const installEvent = usePwaStore((s) => s.installEvent);
  const installed = usePwaStore((s) => s.installed);
  const [dismissedAt, setDismissedAt] = useState<number | null>(() => readDismissedAt());

  const offer = installOffer({
    standalone: isStandalone(),
    installed,
    hasNativePrompt: !!installEvent,
    ios: isIosDevice(),
    dismissedAt,
    now: Date.now(),
  });

  if (!updateAvailable && !offer) return null;

  const dismiss = () => { const now = Date.now(); writeDismissedAt(now); setDismissedAt(now); };

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 px-3"
      style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
    >
      {updateAvailable && (
        <div role="status" className={card}>
          <p className="text-sm font-semibold text-text-primary">A new version of Kith is ready</p>
          <p className="text-xs text-text-secondary mt-0.5">Reload to get the latest improvements. Finish what you’re doing first if you like.</p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" onClick={applyUpdate}>Reload now</Button>
          </div>
        </div>
      )}

      {offer === 'native' && (
        <div role="region" aria-label="Install Kith" className={card}>
          <div className={row}>
          <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-text-primary">Install Kith</p>
          <p className="text-xs text-text-secondary mt-0.5 hidden sm:block">Open it from your home screen or desktop, like any other app.</p>
          </div>
          <div className={actions}>
            <Button size="sm" onClick={() => { void promptInstall().then((r) => { if (r === 'dismissed') dismiss(); }); }}>Install</Button>
            <Button size="sm" variant="ghost" onClick={dismiss}>Not now</Button>
          </div>
          </div>
        </div>
      )}

      {offer === 'ios' && (
        <div role="region" aria-label="Install Kith" className={card}>
          <div className={row}>
          <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-text-primary">Add Kith to your Home Screen</p>
          <p className="text-xs text-text-secondary mt-0.5">
            Tap Share, then <strong>Add to Home Screen</strong>.<span className="hidden sm:inline"> You’ll also be able to turn on push notifications.</span>
          </p>
          </div>
          <div className={actions}>
            <Button size="sm" variant="ghost" onClick={dismiss}>Got it</Button>
          </div>
          </div>
        </div>
      )}
    </div>
  );
}
