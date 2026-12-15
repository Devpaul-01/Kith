import { useState } from 'react';
import { authService, type PushTestResult } from '@/services/auth.service';
import { Spinner } from '@/components/ui/Spinner';

/** Long enough to leave the app after tapping. */
const DELAY_SECONDS = 10;

/**
 * Sends one real push to this account's registered device and says what
 * happened, so "push is enabled but nothing shows up" can be traced to a
 * specific cause instead of guessed at.
 */
export function PushTestButton() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PushTestResult | null>(null);
  const [failed, setFailed] = useState(false);

  const [waiting, setWaiting] = useState(false);

  async function run(delaySeconds = 0) {
    setBusy(true); setResult(null); setFailed(false); setWaiting(delaySeconds > 0);
    try {
      setResult(await authService.sendTestPush(delaySeconds));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false); setWaiting(false);
    }
  }

  return (
    <div className="mt-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => run()}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-slate-50 disabled:opacity-50"
        >
          {busy && !waiting && <Spinner size="sm" />}
          Send test notification
        </button>
        <button
          type="button"
          onClick={() => run(DELAY_SECONDS)}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-slate-50 disabled:opacity-50"
        >
          {busy && waiting && <Spinner size="sm" />}
          Send in {DELAY_SECONDS} seconds
        </button>
      </div>
      {waiting && (
        <p className="mt-2 text-xs text-text-secondary">
          Sending in {DELAY_SECONDS} seconds. Switch to your home screen or another app now to see how a background notification looks.
        </p>
      )}

      <div role="status" aria-live="polite" className="mt-2 text-xs">
        {result?.ok && (
          <p className="text-text-secondary">
            Sent. If nothing appears, switch to another app or minimise Kith first: while a Kith window is open and visible, it
            shows an in-app alert instead of a system notification.
          </p>
        )}
        {result && !result.ok && (
          <p className="text-amber-700">
            {result.message} <span className="text-text-secondary">({result.stage}: {result.code})</span>
          </p>
        )}
        {failed && <p className="text-amber-700">Couldn’t reach the server. Check your connection and try again.</p>}
      </div>
    </div>
  );
}
