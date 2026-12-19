import { useEffect, useRef, useState } from 'react';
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
import { hasFragmentTokens, isEmailLinkFragment, takeGoogleSignInStarted } from '@/utils/oauthFlow';
import { Button } from '@/components/ui/Button';

export default function CallbackPage() {
  const nav = useNavigate();
  const { setSession, setDbUser } = useAuthStore();
  const { setActive } = useWorkspaceStore();
  // An e-mail link can be opened by anyone the link was forwarded or pasted to, so the
  // person must confirm which account they are about to be signed in to (AUTH-14).
  const [confirming, setConfirming] = useState<{ email: string; refreshToken: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const dropLibrarySession = () => supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);

  function fail(err: unknown) {
    const e = err as { kind?: string; message?: string };
    if (e?.kind === 'link_expired') {
      // An e-mail link is single-use and short-lived: say so, and go where a new one can be requested.
      showToast.error(e.message ?? 'That link has expired.');
      nav('/signup/verify-email');
      return;
    }
    showToast.error(e?.kind === 'cancelled' || e?.kind === 'other' ? (e.message as string) : 'We couldn’t complete your sign-in. Please try again.');
    nav('/login');
  }

  async function finish() {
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
  }

  async function establishFromRefreshToken(refreshToken: string) {
    const established = await authService.establishSession(refreshToken);
    // The backend rotated the refresh token, so the library's copy is dead. Drop it
    // (locally only) so it cannot try to refresh, and keep just the new access token.
    await dropLibrarySession();
    setSession(established.access_token, established.expires_in);
  }

  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice in development
    started.current = true;

    // Read before anything else: the auth library may consume the URL.
    const hash = window.location.hash;
    const callbackError = readCallbackError(hash, window.location.search);

    async function completeSignIn(): Promise<'done' | 'confirm'> {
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
        return 'done';
      }

      // Implicit flow: Supabase sends the tokens in the URL fragment, which the
      // client library turns into a session. A link someone else crafted can carry
      // *their* tokens here, so: Google tokens are only accepted when this tab started
      // a Google sign-in, and e-mail-link tokens only after the person confirms them.
      const emailLink = isEmailLinkFragment(hash);
      if (hasFragmentTokens(hash) && !emailLink && !takeGoogleSignInStarted()) {
        await dropLibrarySession();
        throw { kind: 'other', message: 'That sign-in link wasn’t started from this browser, so we didn’t use it. Please sign in again.' };
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('No session returned from Supabase');
      if (emailLink) {
        setConfirming({ email: session.user?.email ?? 'this account', refreshToken: session.refresh_token });
        return 'confirm';
      }
      // The backend hands back the new refresh token as an httpOnly cookie; without it
      // the first reload cannot restore the session and signs the user out.
      await establishFromRefreshToken(session.refresh_token);
      return 'done';
    }

    completeSignIn().then((outcome) => (outcome === 'done' ? finish() : undefined)).catch(fail);
  }, []);

  async function confirm() {
    if (!confirming) return;
    setBusy(true);
    try {
      await establishFromRefreshToken(confirming.refreshToken);
    } catch (err) {
      await dropLibrarySession();
      fail(err);
      return;
    }
    setConfirming(null);
    await finish();
  }

  async function cancel() {
    await dropLibrarySession();
    nav('/login');
  }

  if (confirming) {
    const signedInAs = useAuthStore.getState().session ? 'You’re currently signed in. Continuing replaces that session.' : null;
    return (
      <div className="space-y-5 py-4" role="alertdialog" aria-labelledby="confirm-title">
        <div>
          <h2 id="confirm-title" className="text-xl font-bold text-text-primary">Continue to your account</h2>
          <p className="text-sm text-text-secondary mt-1">
            This link will sign you in as <strong>{confirming.email}</strong>.
          </p>
          {signedInAs && <p className="text-sm text-amber-700 mt-2">{signedInAs}</p>}
          <p className="text-xs text-text-secondary mt-2">Only continue if you asked for this e-mail. If you didn’t, close this page.</p>
        </div>
        <div className="flex gap-3">
          <Button onClick={confirm} loading={busy}>Continue</Button>
          <Button variant="secondary" onClick={cancel} disabled={busy}>Cancel</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-4 py-8">
      <Spinner size="lg" />
      <p className="text-sm text-text-secondary">Completing sign in…</p>
    </div>
  );
}
