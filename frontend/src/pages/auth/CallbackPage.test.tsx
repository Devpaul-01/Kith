import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

const { auth, sb, toast } = vi.hoisted(() => ({
  toast: { error: vi.fn(), success: vi.fn() },
  auth: { googleCallback: vi.fn(), establishSession: vi.fn(), register: vi.fn(), getMe: vi.fn() },
  sb: { getSession: vi.fn(), signOut: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: auth }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));
vi.mock('@/lib/supabase', () => ({ supabase: { auth: sb } }));

import CallbackPage from './CallbackPage';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { markGoogleSignInStarted } from '@/utils/oauthFlow';

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderCallback() {
  return render(
    <MemoryRouter initialEntries={['/auth/callback']}>
      <Routes>
        <Route path="/auth/callback" element={<CallbackPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const me = (memberships: unknown[]) => ({ user: { id: 'u1' }, memberships });
const membership = (id: string) => ({ workspace_id: id });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  useAuthStore.getState().clear();
  useWorkspaceStore.getState().clear();
  // Supabase sends people back here with ?code=... after Google or an email link
  window.history.pushState({}, '', '/auth/callback?code=abc');
  auth.googleCallback.mockResolvedValue({ access_token: 'tok', expires_in: 3600 });
  auth.register.mockResolvedValue({});
  sb.getSession.mockResolvedValue({ data: { session: null } });
  sb.signOut.mockResolvedValue({ error: null });
});

describe('<CallbackPage /> after Google or the email confirmation link', () => {
  it('returns to a pending invite for someone who already has a workspace', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.getMe.mockResolvedValue(me([membership('w1')]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
    expect(localStorage.getItem('pendingInviteToken')).toBeNull();
  });

  it('returns to a pending invite for a brand-new account', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.getMe.mockResolvedValue(me([]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
  });

  it('keeps the pending invite when completing sign-in fails', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.getMe.mockRejectedValue(new Error('boom'));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(localStorage.getItem('pendingInviteToken')).toBe('abc123');
  });

  it('opens the dashboard for a single workspace when no invite is pending', async () => {
    auth.getMe.mockResolvedValue(me([membership('w1')]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/dashboard');
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('w1');
  });

  it('asks which workspace for several memberships when no invite is pending', async () => {
    auth.getMe.mockResolvedValue(me([membership('w1'), membership('w2')]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/workspace/select');
  });

  it('starts workspace creation for an account with none when no invite is pending', async () => {
    auth.getMe.mockResolvedValue(me([]));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/workspace/create');
  });
});

describe('<CallbackPage /> session from the URL fragment (AUTH-02)', () => {
  beforeEach(() => {
    markGoogleSignInStarted();
    window.history.pushState({}, '', '/auth/callback#access_token=url-at&refresh_token=url-rt');
    sb.getSession.mockResolvedValue({
      data: { session: { access_token: 'url-at', refresh_token: 'url-rt', expires_in: 3600 } },
    });
    auth.establishSession.mockResolvedValue({ access_token: 'cookie-at', expires_in: 1800 });
    auth.getMe.mockResolvedValue(me([membership('w1')]));
  });

  it('hands the refresh token to the backend so the refresh cookie gets set', async () => {
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/dashboard');
    expect(auth.establishSession).toHaveBeenCalledWith('url-rt');
  });

  it('keeps only the access token the backend returned, not the one from the URL', async () => {
    renderCallback();
    await screen.findByTestId('where');

    expect(useAuthStore.getState().session?.access_token).toBe('cookie-at');
    expect(useAuthStore.getState().session?.expires_in).toBe(1800);
  });

  it('drops the library copy of the rotated session', async () => {
    renderCallback();
    await screen.findByTestId('where');

    expect(sb.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('goes back to login when the backend refuses the session', async () => {
    auth.establishSession.mockRejectedValue(new Error('refused'));
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(useAuthStore.getState().session).toBeNull();
  });
});

describe('<CallbackPage /> when the link or sign-in failed (AUTH-15)', () => {
  it('an expired or used e-mail link says so and goes to the resend page', async () => {
    window.history.pushState({}, '', '/auth/callback#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/signup/verify-email');
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/expired or was already used/i));
    expect(auth.establishSession).not.toHaveBeenCalled();
  });

  it('a cancelled Google sign-in says it was cancelled, not "OAuth failed"', async () => {
    window.history.pushState({}, '', '/auth/callback?error=access_denied&error_description=The+user+denied+access');
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/cancelled/i));
  });

  it('no longer shows "OAuth failed" for a link problem', async () => {
    window.history.pushState({}, '', '/auth/callback#error=access_denied&error_code=otp_expired');
    renderCallback();
    await screen.findByTestId('where');

    expect(toast.error).not.toHaveBeenCalledWith(expect.stringMatching(/oauth/i));
  });

  it('a failure with no URL detail gets a generic message, not "OAuth failed"', async () => {
    markGoogleSignInStarted();
    window.history.pushState({}, '', '/auth/callback#access_token=a&refresh_token=b');
    sb.getSession.mockResolvedValue({ data: { session: null } });
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/couldn’t complete your sign-in/i));
  });
});

describe('<CallbackPage /> crafted links (AUTH-14)', () => {
  const session = { access_token: 'atk', refresh_token: 'rtk', expires_in: 3600, user: { email: 'victim-link@example.com' } };
  beforeEach(() => {
    sb.getSession.mockResolvedValue({ data: { session } });
    auth.establishSession.mockResolvedValue({ access_token: 'cookie-at', expires_in: 1800 });
    auth.getMe.mockResolvedValue(me([membership('w1')]));
  });

  it('refuses Google-style tokens when this tab never started a Google sign-in', async () => {
    window.history.pushState({}, '', '/auth/callback#access_token=atk&refresh_token=rtk&provider_token=g');
    renderCallback();

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(auth.establishSession).not.toHaveBeenCalled();
    expect(useAuthStore.getState().session).toBeNull();
    expect(sb.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/wasn’t started from this browser/i));
  });

  it('accepts Google-style tokens only once per started sign-in', async () => {
    markGoogleSignInStarted();
    window.history.pushState({}, '', '/auth/callback#access_token=atk&refresh_token=rtk');
    const first = renderCallback();
    expect(await screen.findByTestId('where')).toHaveTextContent('/app/dashboard');
    first.unmount();

    window.history.pushState({}, '', '/auth/callback#access_token=atk&refresh_token=rtk');
    renderCallback();
    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
  });

  it('asks which account an e-mail link will sign in before using it', async () => {
    window.history.pushState({}, '', '/auth/callback#access_token=atk&refresh_token=rtk&type=signup');
    renderCallback();

    expect(await screen.findByText('victim-link@example.com')).toBeInTheDocument();
    expect(auth.establishSession).not.toHaveBeenCalled();
    expect(useAuthStore.getState().session).toBeNull();
  });

  it('signs in as the confirmed account after Continue', async () => {
    window.history.pushState({}, '', '/auth/callback#access_token=atk&refresh_token=rtk&type=signup');
    renderCallback();
    fireEvent.click(await screen.findByRole('button', { name: /continue/i }));

    expect(await screen.findByTestId('where')).toHaveTextContent('/app/dashboard');
    expect(auth.establishSession).toHaveBeenCalledWith('rtk');
  });

  it('drops the link session and goes to login on Cancel', async () => {
    window.history.pushState({}, '', '/auth/callback#access_token=atk&refresh_token=rtk&type=signup');
    renderCallback();
    fireEvent.click(await screen.findByRole('button', { name: /cancel/i }));

    expect(await screen.findByTestId('where')).toHaveTextContent('/login');
    expect(auth.establishSession).not.toHaveBeenCalled();
    expect(sb.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});
