import { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { useAuthStore } from '@/store/authStore';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import {
  shouldAskForPush, readPushPromptState, recordPushPromptShown, recordPushPromptDismissed,
} from '@/pwa/pushPrompt';
import { Button } from '@/components/ui/Button';

/** Let the page settle before a card appears over it. */
const SHOW_DELAY_MS = 2500;

/**
 * Asks signed-in users to turn on push notifications: right after they first
 * sign in (i.e. after registering), and again later if they never answered or
 * said "Not now" (see pwa/pushPrompt for the back-off). The browser's own
 * permission dialog only opens from the button here, never by itself.
 * Mount once in the signed-in layout.
 */
export function PushPrompt({ delayMs = SHOW_DELAY_MS }: { delayMs?: number }) {
  const userId = useAuthStore((s) => s.dbUser?.id);
  const push = usePushNotifications();
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const { support, permission, enabled, error } = push;

  useEffect(() => {
    if (!userId || visible || dismissed) return;
    if (!shouldAskForPush({ support, permission, enabled, state: readPushPromptState(userId), now: Date.now() })) return;
    const timer = setTimeout(() => { recordPushPromptShown(userId); setVisible(true); }, delayMs);
    return () => clearTimeout(timer);
  }, [userId, support, permission, enabled, visible, dismissed, delayMs]);

  // The permission dialog was closed without an answer: count it as "Not now".
  useEffect(() => {
    if (visible && error && userId) { recordPushPromptDismissed(userId); setDismissed(true); }
  }, [visible, error, userId]);

  // Accepted, blocked or turned on elsewhere while the card was up: nothing left to ask.
  const stillRelevant = support === 'supported' && permission === 'default' && !enabled;
  if (!visible || dismissed || !stillRelevant) return null;

  const notNow = () => { if (userId) recordPushPromptDismissed(userId); setDismissed(true); };

  return (
    <div className="pointer-events-none fixed inset-x-0 top-16 z-40 flex justify-center px-3">
      <div role="region" aria-label="Turn on notifications" className="pointer-events-auto w-full max-w-md rounded-xl border border-border bg-white px-4 py-3 shadow-lg">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden="true">
            <BellRing size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-text-primary">Turn on notifications</p>
            <p className="mt-0.5 text-xs text-text-secondary">Get alerted about tasks, contributions and reminders even when Kith is closed.</p>
            <div className="mt-3 flex gap-2">
              <Button size="sm" loading={push.busy} onClick={() => { void push.enable(); }}>Turn on</Button>
              <Button size="sm" variant="ghost" onClick={notNow}>Not now</Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
