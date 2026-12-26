import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { api, toast } = vi.hoisted(() => ({
  api: { updateProfile: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: { updateProfile: (...a: unknown[]) => api.updateProfile(...a) } }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));
vi.mock('@/components/notifications/PushNotificationToggle', () => ({ PushNotificationToggle: () => <div>push toggle</div> }));

import { ProfilePreferences } from './ProfilePreferences';
import { useAuthStore } from '@/store/authStore';

const user = (digest: boolean) => ({ id: 'u1', email_digest_enabled: digest, preferred_language: 'en' }) as any;
const mount = (digest: boolean) => render(<QueryClientProvider client={new QueryClient()}><ProfilePreferences user={user(digest)} /></QueryClientProvider>);
const digestBox = () => screen.getByRole('checkbox');

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ dbUser: user(false), memberships: [] });
});

describe('<ProfilePreferences /> email digest toggle', () => {
  it('turning it on saves, updates the user and confirms "enabled" (used to throw a ReferenceError)', async () => {
    api.updateProfile.mockResolvedValue({ user: user(true) });
    mount(false);

    await userEvent.click(digestBox());

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Email notifications enabled'));
    expect(api.updateProfile).toHaveBeenCalledWith({ email_digest_enabled: true });
    expect(useAuthStore.getState().dbUser?.email_digest_enabled).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('turning it off confirms "disabled"', async () => {
    api.updateProfile.mockResolvedValue({ user: user(false) });
    mount(true);

    await userEvent.click(digestBox());

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Email notifications disabled'));
    expect(api.updateProfile).toHaveBeenCalledWith({ email_digest_enabled: false });
  });

  it('a failed save shows an error and does not claim success', async () => {
    api.updateProfile.mockRejectedValue(new Error('500'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mount(false);

    await userEvent.click(digestBox());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to update preference'));
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('<ProfilePreferences /> wording (F-06)', () => {
  it('describes what the setting really controls: dispute and announcement emails, not a weekly digest', () => {
    mount(true);
    expect(screen.getByText(/email notifications — disputes and announcements/i)).toBeInTheDocument();
    expect(screen.getByText(/disputed or an admin posts an announcement/i)).toBeInTheDocument();
    expect(screen.queryByText(/weekly/i)).toBeNull();
  });
});
