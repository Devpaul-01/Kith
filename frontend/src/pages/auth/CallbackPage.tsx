import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { authService } from '@/services/auth.service';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { Spinner } from '@/components/ui/Spinner';
import showToast from '@/lib/toast';
import type { User, Membership } from '@/types/models';
import { takePendingInvitePath } from '@/utils/pendingInvite';
import { readCallbackError } from '@/utils/authCallbackError';

export default function CallbackPage() {
  const nav = useNavigate();
  const { setSession, setDbUser } = useAuthStore();
  const { setActive } = useWorkspaceStore();

  useEffect(() => {
    // Read before anything else: the auth library may consume the URL.
    const callbackError = readCallbackError(window.location.hash, window.location.search);

    async function completeSignIn() {
      if (callbackError) throw callbackError;
      // Documented flow (see docs/API_REFERENCE.md "Google OAuth"): Supabase
      // redirects back here with ?code=..., which the backend exchanges for
      // a session via POST /auth/google/callback. That call also sets the
      // httpOnly refresh_token cookie the same way email/password login
      // does, which /auth/refresh depends on — going through the backend
      // here (rather than reading the session client-side only) is what
      // keeps Google-authenticated sessions able to silently refresh.
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');

      if (code) {
        const result = await authService.googleCallback(code) as {
          access_token: string; expires_in?: number;
        };
        // authStore intentionally holds only the access token and its TTL —
        // the refresh token lives solely in the httpOnly cookie that this
        // call just set (see store/authStore.ts). Silent refresh then works
        // the same way it does for email/password logins.
        setSession(result.access_token, result.expires_in);
        return;
      }

      // Implicit flow: Supabase sends the tokens in the URL fragment, which the
      // client library turns into a session. The refresh token is then handed to
      // the backend once so it can set the httpOnly refresh cookie; without that
      // the first reload cannot restore the session and signs the user out.
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('No session returned from Supabase');
      const established = await authService.establishSession(session.refresh_token);
      // The backend rotated the refresh token, so the library's copy is dead. Drop it
      // (locally only) so it cannot try to refresh, and keep just the new access token.
      await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
      setSession(established.access_token, established.expires_in);
    }

    completeSignIn().then(async () => {
      try {
        await authService.register();
        const { user, memberships } = await authService.getMe() as { user: User; memberships: Membership[] };
        setDbUser(user, memberships);
        // An invite opened before signing in comes first, whatever workspaces they already have.
        // This page is also where the email confirmation link lands.
        const pendingInvite = takePendingInvitePath();
        if (pendingInvite) { nav(pendingInvite); return; }
        if (!memberships || memberships.length === 0) { nav('/workspace/create'); return; }
        if (memberships.length === 1) { setActive(memberships[0].workspace_id); nav('/app/dashboard'); return; }
        nav('/workspace/select');
      } catch { showToast.error('Failed to complete sign in.'); nav('/login'); }
    }).catch((err: unknown) => {
      const e = err as { kind?: string; message?: string };
      if (e?.kind === 'link_expired') {
        // An e-mail link is single-use and short-lived: say so, and go where a new one can be requested.
        showToast.error(e.message ?? 'That link has expired.');
        nav('/signup/verify-email');
        return;
      }
      showToast.error(e?.kind === 'cancelled' || e?.kind === 'other' ? (e.message as string) : 'We couldn’t complete your sign-in. Please try again.');
      nav('/login');
    });
  }, []);

  return (
    <div className="flex flex-col items-center gap-4 py-8">
      <Spinner size="lg" />
      <p className="text-sm text-text-secondary">Completing sign in…</p>
    </div>
  );
}
