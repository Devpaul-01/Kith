import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMe, reload } = vi.hoisted(() => ({ getMe: vi.fn(), reload: vi.fn() }));
vi.mock('@/services/auth.service', () => ({ authService: { getMe: () => getMe() } }));
vi.mock('@/router', () => ({ router: {} }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, RouterProvider: () => <div>the app</div> };
});

import { AppBootstrap } from './App';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

const SESSION = { access_token: 'tok', refresh_token: 'ref', expires_in: 3600 } as any;
const mount = () => render(<QueryClientProvider client={new QueryClient()}><AppBootstrap /></QueryClientProvider>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  document.body.innerHTML = '';
  useAuthStore.setState({ session: SESSION, dbUser: null, memberships: [] });
  useWorkspaceStore.setState({ activeWorkspaceId: null });
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload, href: 'https://app.kith.test/app/dashboard' } });
});

describe('AppBootstrap — startup failures', () => {
  it('loads the user and renders the app on success', async () => {
    getMe.mockResolvedValue({ user: { id: 'u1' }, memberships: [] });
    mount();
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(useAuthStore.getState().dbUser?.id).toBe('u1');
  });

  it('OFFLINE launch (network error): keeps the session and shows the connection screen instead of signing out', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' });
    mount();

    expect(await screen.findByRole('alert')).toHaveTextContent(/offline|can’t reach/i);
    expect(useAuthStore.getState().session).toEqual(SESSION); // still signed in
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
  });

  it('a server error (5xx) also keeps the session', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, response: { status: 503 } });
    mount();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(useAuthStore.getState().session).toEqual(SESSION);
  });

  it('a rejected session (401/403) still signs the user out, as before', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, response: { status: 401 } });
    mount();

    expect(await screen.findByText('the app')).toBeInTheDocument(); // router decides (-> login)
    await waitFor(() => expect(useAuthStore.getState().session).toBeNull());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('"Try again" reloads the app', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, code: 'ERR_NETWORK' });
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /try again/i }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads by itself when the connection comes back', async () => {
    getMe.mockRejectedValue({ isAxiosError: true, code: 'ERR_NETWORK' });
    mount();
    await screen.findByRole('alert');
    window.dispatchEvent(new Event('online'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not call the API at all when there is no session (signed-out visitors / public pages)', async () => {
    useAuthStore.setState({ session: null });
    mount();
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(getMe).not.toHaveBeenCalled();
  });
});
