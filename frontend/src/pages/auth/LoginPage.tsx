import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Input } from '@/components/ui/Input';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Button } from '@/components/ui/Button';

import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import showToast from '@/lib/toast';
import { getErrorMessage, parseApiError } from '@/utils/errors';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { User, Membership } from '@/types/models';
import { authService } from '@/services/auth.service';
import { takePendingInvitePath } from '@/utils/pendingInvite';
import { returnPathFrom } from '@/utils/returnPath';
import { markGoogleSignInStarted } from '@/utils/oauthFlow';

const schema = z.object({ email: z.string().email('Invalid email'), password: z.string().min(1, 'Required') });
type Form = z.infer<typeof schema>;

export default function LoginPage() {
  const nav = useNavigate();
  const location = useLocation();
  // Set by ProtectedRoute: the page this person tried to open while signed out.
  const returnTo = returnPathFrom(location.state);
  const [params] = useSearchParams();
  const [showVerifyBanner, setShowVerifyBanner] = useState(false);
  // The address that was just rejected as unverified, so the resend page can use it.
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | undefined>();
  const { setSession, setDbUser } = useAuthStore();
  const { setActive } = useWorkspaceStore();
  const { register, handleSubmit, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema) });

  // Shown inline (not as a toast) so it is still there after the page settles.
  const reason = params.get('reason');
  const notice =
    reason === 'session_expired' ? 'Your session expired. Please log in again.'
    : reason === 'signed_out' ? 'You were signed out in another tab. Log in again to continue.'
    : reason === 'account_changed' ? 'Another account signed in on this browser, so this tab was signed out. Log in again to continue.'
    : null;

  const { mutate, isPending } = useMutation({
    mutationFn: (d: Form) => authService.login(d),
    onSuccess: (data: unknown) => {
      const d = data as { access_token: string; expires_in: number; user: User | null; memberships: Membership[] };
      setSession(d.access_token, d.expires_in);
      setDbUser(d.user, d.memberships);

      if (!d.user) {
        // The account exists but has no profile row (a sign-up that failed half way). The session
        // is valid, so finish setup on the profile page instead of leaving the user stuck here.
        // The pending invite is kept; the invite is resumed after setup completes sign-in.
        nav('/register');
        return;
      }

      // Resume the invite they opened before signing in. Without the return the
      // workspace redirects below would run as well, and the last navigation wins.
      const pendingInvite = takePendingInvitePath();
      if (pendingInvite) { nav(pendingInvite); return; }

      if (d.memberships.length === 0) { nav('/workspace/create'); return; }
      if (d.memberships.length === 1) { setActive(d.memberships[0].workspace_id); nav(returnTo ?? '/app/dashboard'); return; }
      // With several workspaces, go back to the requested page only if the workspace they last
      // used is still theirs; otherwise they have to pick one first.
      const { activeWorkspaceId } = useWorkspaceStore.getState();
      if (returnTo && activeWorkspaceId && d.memberships.some((m) => m.workspace_id === activeWorkspaceId)) { nav(returnTo); return; }
      nav('/workspace/select');
    },
    onError: (e: unknown, variables: Form) => {
      // The error that reaches here is the raw AxiosError: status and message live under
      // response, so read them through parseApiError (reading err.status directly never matched).
      const err = parseApiError(e);
      if (err.status === 422 && err.message.toLowerCase().includes('verify')) { setUnverifiedEmail(variables.email); setShowVerifyBanner(true); return; }
      showToast.error(getErrorMessage(e));
    },
  });

  const googleMutation = useMutation({
    mutationFn: () => { markGoogleSignInStarted(); return authService.getGoogleUrl(`${window.location.origin}/auth/callback`); },
    onSuccess: (d: unknown) => { window.location.href = (d as { url: string }).url; },
    onError: (e: unknown) => showToast.error(getErrorMessage(e)),
  });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-text-primary">Welcome back</h2>
        <p className="text-sm text-text-secondary mt-1">Sign in to your account</p>
      </div>
      {notice && (
        <div role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{notice}</div>
      )}
      {showVerifyBanner && (
        <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-3 text-sm text-yellow-800">
          Please verify your email before logging in.{' '}
          <Link to="/signup/verify-email" state={{ email: unverifiedEmail }} className="font-semibold underline">Resend link</Link>
        </div>
      )}
      <form onSubmit={handleSubmit(d => mutate(d))} className="space-y-4">
        <Input label="Email" type="email" placeholder="you@example.com" error={errors.email?.message} {...register('email')} />
        <PasswordInput label="Password" placeholder="••••••••" error={errors.password?.message} {...register('password')} />
        <div className="text-right">
          <Link to="/auth/forgot-password" className="text-xs text-primary hover:underline">Forgot password?</Link>
        </div>
        <Button type="submit" fullWidth loading={isPending}>Sign in</Button>
      </form>
      <div className="relative">
        <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-border" /></div>
        <div className="relative flex justify-center text-xs text-text-secondary"><span className="bg-white px-3">or</span></div>
      </div>
      <Button variant="secondary" fullWidth onClick={() => googleMutation.mutate()} loading={googleMutation.isPending}>
        Continue with Google
      </Button>
      <p className="text-center text-sm text-text-secondary">
        Don't have an account?{' '}<Link to="/signup" className="text-primary font-semibold hover:underline">Sign up</Link>
      </p>
    </div>
  );
}
