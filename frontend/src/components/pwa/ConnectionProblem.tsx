import { useEffect, useState } from 'react';
import { WifiOff, CloudOff } from 'lucide-react';
import { Button } from '@/components/ui/Button';

/**
 * Full-screen state for "the app opened but can't reach Kith". Shown instead
 * of a half-broken app. Nothing financial is cached for offline use on
 * purpose, so there is nothing else to show; reconnecting reloads
 * automatically.
 */
export function ConnectionProblem({ onRetry }: { onRetry: () => void }) {
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => {
    const goOnline = () => { setOnline(true); onRetry(); };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => { window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline); };
  }, [onRetry]);

  const Icon = online ? CloudOff : WifiOff;

  return (
    <main role="alert" className="min-h-screen flex items-center justify-center bg-surface-page px-6 text-center"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="max-w-sm flex flex-col items-center gap-3">
        <div className="text-4xl font-extrabold tracking-tight text-text-primary" aria-hidden="true">ki<span className="text-primary">th</span></div>
        <Icon size={28} className="text-text-secondary" aria-hidden="true" />
        <h1 className="text-lg font-bold text-text-primary">{online ? 'We can’t reach Kith right now' : 'You’re offline'}</h1>
        <p className="text-sm text-text-secondary">
          {online
            ? 'Something went wrong on our side or your connection is unstable. You’re still signed in. Try again in a moment.'
            : 'Kith needs a connection to show your group’s money. You’re still signed in, and it’ll reload as soon as you’re back online.'}
        </p>
        <Button onClick={onRetry}>Try again</Button>
        <p className="text-xs text-text-secondary">For your privacy, financial details are never stored on this device for offline use.</p>
      </div>
    </main>
  );
}
