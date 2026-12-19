import { useEffect, useState } from 'react';
import { RouterProvider } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { router } from '@/router';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { authService } from '@/services/auth.service';
import { consumePushWorkspaceParam } from '@/pwa/pushDeepLink';
import { classifyBootError } from '@/pwa/bootError';
import { ConnectionProblem } from '@/components/pwa/ConnectionProblem';
import { Spinner } from '@/components/ui/Spinner';
import { Button } from '@/components/ui/Button';
import type { User, Membership } from '@/types/models';

function removeSplash(cb: () => void) {
  const splash = document.getElementById('splash');
  if (splash) {
    splash.style.opacity = '0';
    splash.style.transition = 'opacity 0.3s ease';
    setTimeout(() => { splash.remove(); cb(); }, 350);
  } else {
    cb();
  }
}

// Shown when restoring a saved session is taking a while (slow network, a cold-starting server).
// Rendering the router now would send a signed-in user to /login, so keep waiting and say so.
function SlowStart() {
  return (
    <main role="status" className="min-h-screen flex items-center justify-center bg-surface-page px-6 text-center">
      <div className="max-w-sm flex flex-col items-center gap-3">
        <Spinner size="lg" />
        <h1 className="text-lg font-bold text-text-primary">Still connecting…</h1>
        <p className="text-sm text-text-secondary">This is taking longer than usual. You’re still signed in; we’ll continue as soon as Kith responds.</p>
        <Button variant="secondary" onClick={() => window.location.reload()}>Try again</Button>
      </div>
    </main>
  );
}

export function AppBootstrap() {
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const { setDbUser, clear } = useAuthStore();
  const { activeWorkspaceId, setActive } = useWorkspaceStore();

  useEffect(() => {
    let done = false;

    function finish() {
      if (done) return;
      done = true;
      removeSplash(() => setReady(true));
    }

    // After 3 seconds, stop showing the splash. If restoring a session is what we are waiting
    // for, show a "still connecting" screen and keep waiting: forcing the router to render
    // without a session would bounce a signed-in user to /login while the refresh is still
    // in flight. With nothing to restore there is nothing to wait for, so render as before.
    const { session, hasSession } = useAuthStore.getState();
    const restoringSession = !!session || hasSession;
    const hardTimeout = setTimeout(() => {
      console.warn('[Kith] Boot is taking longer than 3 seconds');
      if (restoringSession) removeSplash(() => { if (!done) setSlow(true); });
      else finish();
    }, 3000);

    async function boot() {
      try {
        // The access token is memory-only, so after a reload get one from the
        // httpOnly refresh cookie before loading the user. null = not signed in
        // (rejected -> cleared) or unreachable (flag kept, shown below).
        let token = useAuthStore.getState().session?.access_token ?? null;
        if (!token && useAuthStore.getState().hasSession) {
          token = await useAuthStore.getState().refreshAccessToken();
          if (!token && useAuthStore.getState().hasSession) throw Object.assign(new Error('offline'), { code: 'ERR_NETWORK' });
        }
        if (token) {
          const result = await authService.getMe() as {
            user: User;
            memberships: Membership[];
          };
          if (result?.user) {
            setDbUser(result.user, result.memberships ?? []);
            if (!activeWorkspaceId && result.memberships?.length === 1) {
              setActive(result.memberships[0].workspace_id);
            }
            // Opened from a push notification while the app was closed
            consumePushWorkspaceParam(result.memberships ?? [], setActive);
          }
        }
      } catch (err) {
        console.error('[Kith] Boot error:', err);
        // Only a rejected session ends the session. Being offline (the normal
        // way to open an installed app without signal) or a 5xx must not
        // sign the user out.
        if (classifyBootError(err) === 'auth') clear();
        else setUnreachable(true);
      } finally {
        clearTimeout(hardTimeout);
        finish();
      }
    }

    boot();

    return () => clearTimeout(hardTimeout);
  }, []);

  if (!ready) return slow ? <SlowStart /> : null;
  if (unreachable) return <ConnectionProblem onRetry={() => window.location.reload()} />;
  return <RouterProvider router={router} />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AppBootstrap />
      
    </QueryClientProvider>
  );
}