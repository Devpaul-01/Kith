import { useEffect, useState } from 'react';
import { useRouteError } from 'react-router-dom';
import { WifiOff, RefreshCw, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { classifyRouteError, type RouteFailure } from '@/pwa/routeError';

const COPY: Record<RouteFailure, { title: string; body: string }> = {
  offline: {
    title: 'You’re offline',
    body: 'This page hasn’t been downloaded to your device yet, and Kith needs a connection to load it. It will open as soon as you’re back online.',
  },
  outdated: {
    title: 'Kith has been updated',
    body: 'A newer version is available and this page can’t load with the old one. Reload to continue; anything you were typing on this page will be lost.',
  },
  other: {
    title: 'Something went wrong',
    body: 'This page ran into a problem. Reloading usually fixes it.',
  },
};

/**
 * Router-level error screen. Replaces React Router's default
 * "Unexpected Application Error!" page. Recognises the two situations that
 * are not bugs (offline; a deploy removed the page's code) and says so.
 */
export function RouteError() {
  const error = useRouteError();
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => { console.error('[RouteError]', error); }, [error]);
  useEffect(() => {
    const on = () => { setOnline(true); window.location.reload(); }; // reconnecting fixes the offline case
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  const kind = classifyRouteError(error, online);
  const { title, body } = COPY[kind];
  const Icon = kind === 'offline' ? WifiOff : kind === 'outdated' ? RefreshCw : AlertCircle;

  return (
    <main role="alert" className="min-h-screen flex items-center justify-center bg-surface-page px-6 text-center"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="max-w-sm flex flex-col items-center gap-3">
        <div className="text-4xl font-extrabold tracking-tight text-text-primary" aria-hidden="true">ki<span className="text-primary">th</span></div>
        <Icon size={28} className="text-text-secondary" aria-hidden="true" />
        <h1 className="text-lg font-bold text-text-primary">{title}</h1>
        <p className="text-sm text-text-secondary">{body}</p>
        <Button onClick={() => window.location.reload()}>{kind === 'offline' ? 'Try again' : 'Reload'}</Button>
      </div>
    </main>
  );
}
