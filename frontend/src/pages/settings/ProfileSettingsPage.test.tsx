import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { api, toast } = vi.hoisted(() => ({
  api: { updateProfile: vi.fn(), getAvatarUploadUrl: vi.fn(), getUserContacts: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: api }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));
vi.mock('@/hooks/useLogout', () => ({ useLogout: () => ({ logout: vi.fn(), isLoggingOut: false }) }));

import ProfileSettingsPage from './ProfileSettingsPage';
import { useAuthStore } from '@/store/authStore';
import type { User } from '@/types/models';

const baseUser = (over: Partial<User> = {}): User => ({
  id: 'u1', email: 'ada@example.test', full_name: 'Ada Lovelace', bio: 'Hello', country_of_residence: 'NG', timezone: 'Africa/Lagos',
  avatar_url: null, push_enabled: false, email_digest_enabled: true, created_at: 'c', updated_at: 'u', ...over,
});

const axiosError = (status: number, message: string, field?: string) => ({
  isAxiosError: true, message: `Request failed with status code ${status}`,
  response: { status, data: { error: { code: 'VALIDATION_FAILED', message, field } } },
});

function mount(user: User = baseUser()) {
  useAuthStore.setState({ session: { access_token: 't', expires_in: 3600 }, hasSession: true, dbUser: user, memberships: [] });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } })}>
      <MemoryRouter><ProfileSettingsPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'Save Changes' });
const png = (name = 'me.png', type = 'image/png', size = 100) => {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};
const choosePhoto = (f: File) => fireEvent.change(screen.getByLabelText('Choose profile photo'), { target: { files: [f] } });

beforeEach(() => {
  vi.clearAllMocks();
  api.getUserContacts.mockResolvedValue({ contacts: [] });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('<ProfileSettingsPage /> stored values display (PROF-12)', () => {
  it('shows the stored country and timezone instead of blank selects', () => {
    mount(baseUser({ country_of_residence: 'NG', timezone: 'UTC' }));
    expect(field('Country of Residence').value).toBe('NG');
    expect(field('Timezone').value).toBe('UTC');
  });

  it('shows a legacy country NAME as that country', () => {
    mount(baseUser({ country_of_residence: 'Nigeria' }));
    expect(field('Country of Residence').value).toBe('NG');
    expect(within(field('Country of Residence')).getByRole('option', { name: 'Nigeria' })).toBeInTheDocument();
  });

  it('keeps unrecognised legacy text selectable rather than blanking it', () => {
    mount(baseUser({ country_of_residence: 'Other' }));
    expect(field('Country of Residence').value).toBe('Other');
    expect(within(field('Country of Residence')).getByRole('option', { name: 'Other (current)' })).toBeInTheDocument();
  });

  it('offers a stored timezone that is not in the usual list', () => {
    mount(baseUser({ timezone: 'Pacific/Chatham' }));
    expect(field('Timezone').value).toBe('Pacific/Chatham');
  });

  it('shows empty selects with a prompt when nothing is stored', () => {
    mount(baseUser({ country_of_residence: undefined, timezone: undefined }));
    expect(field('Country of Residence').value).toBe('');
    expect(field('Timezone').value).toBe('');
  });
});

describe('<ProfileSettingsPage /> saving (PROF-05, PROF-10)', () => {
  it('sends only the fields that changed, so untouched legacy values are never rewritten', async () => {
    api.updateProfile.mockResolvedValue({ user: baseUser({ full_name: 'Ada King', country_of_residence: 'Nigeria' }) });
    mount(baseUser({ country_of_residence: 'Nigeria' }));
    await userEvent.clear(field('Full Name'));
    await userEvent.type(field('Full Name'), 'Ada King');
    await userEvent.click(save());
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledTimes(1));
    expect(api.updateProfile).toHaveBeenCalledWith({ full_name: 'Ada King' });
    expect(toast.success).toHaveBeenCalledWith('Profile updated');
  });

  it('tells the person when there is nothing to save instead of calling the API', async () => {
    mount();
    await userEvent.click(save());
    expect(toast.info).toHaveBeenCalledWith('No changes to save');
    expect(api.updateProfile).not.toHaveBeenCalled();
  });

  it('a double-click on Save sends one request', async () => {
    let release: (v: unknown) => void = () => {};
    api.updateProfile.mockReturnValue(new Promise((r) => { release = r; }));
    mount();
    await userEvent.clear(field('Full Name'));
    await userEvent.type(field('Full Name'), 'Ada King');
    await userEvent.dblClick(save());
    expect(api.updateProfile).toHaveBeenCalledTimes(1);
    release({ user: baseUser({ full_name: 'Ada King' }) });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('updates the stored user and clears the dirty state after a successful save', async () => {
    api.updateProfile.mockResolvedValue({ user: baseUser({ full_name: 'Ada King' }) });
    mount();
    await userEvent.clear(field('Full Name'));
    await userEvent.type(field('Full Name'), 'Ada King');
    await userEvent.click(save());
    await waitFor(() => expect(useAuthStore.getState().dbUser?.full_name).toBe('Ada King'));
    await userEvent.click(save());
    expect(toast.info).toHaveBeenCalledWith('No changes to save');
  });

  it('a failed save keeps what was typed and says why', async () => {
    api.updateProfile.mockRejectedValue(axiosError(500, 'x'));
    mount();
    await userEvent.clear(field('Full Name'));
    await userEvent.type(field('Full Name'), 'Ada King');
    await userEvent.click(save());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to update profile'));
    expect(field('Full Name').value).toBe('Ada King');
  });

  it('shows the server reason next to the field it is about', async () => {
    api.updateProfile.mockRejectedValue(axiosError(400, 'Select a valid timezone', 'timezone'));
    mount();
    await userEvent.selectOptions(field('Timezone'), 'UTC');
    await userEvent.click(save());
    expect(await screen.findByText('Select a valid timezone')).toBeInTheDocument();
    expect(field('Timezone')).toHaveAttribute('aria-invalid', 'true');
    expect(toast.error).toHaveBeenCalledWith('Select a valid timezone');
  });

  it('name shorter than 2 characters is blocked inline with no request', async () => {
    mount();
    await userEvent.clear(field('Full Name'));
    await userEvent.type(field('Full Name'), 'A');
    await userEvent.click(save());
    expect(await screen.findByText('Name must be at least 2 characters')).toBeInTheDocument();
    expect(api.updateProfile).not.toHaveBeenCalled();
  });

  it('changing the country to the empty prompt is refused with a message', async () => {
    mount();
    await userEvent.selectOptions(field('Country of Residence'), '');
    await userEvent.click(save());
    expect(await screen.findByText('Choose a country to save')).toBeInTheDocument();
    expect(api.updateProfile).not.toHaveBeenCalled();
  });

  it('saves a newly chosen country and timezone as ISO code and IANA id', async () => {
    api.updateProfile.mockResolvedValue({ user: baseUser({ country_of_residence: 'GH', timezone: 'Africa/Accra' }) });
    mount();
    await userEvent.selectOptions(field('Country of Residence'), 'GH');
    await userEvent.selectOptions(field('Timezone'), 'Africa/Accra');
    await userEvent.click(save());
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledWith({ country_of_residence: 'GH', timezone: 'Africa/Accra' }));
  });
});

describe('<ProfileSettingsPage /> bio (PROF-10)', () => {
  it('shows a live character counter', async () => {
    mount(baseUser({ bio: '' }));
    expect(screen.getByText('0/500 characters')).toBeInTheDocument();
    await userEvent.type(field('Bio'), 'hello');
    expect(screen.getByText('5/500 characters')).toBeInTheDocument();
  });

  it('cannot type past 500, and the field says so', () => {
    mount();
    expect(field('Bio')).toHaveAttribute('maxlength', '500');
  });

  it('accepts exactly 500 characters and saves', async () => {
    api.updateProfile.mockResolvedValue({ user: baseUser({ bio: 'x'.repeat(500) }) });
    mount(baseUser({ bio: '' }));
    fireEvent.change(field('Bio'), { target: { value: 'x'.repeat(500) } });
    await userEvent.click(save());
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledWith({ bio: 'x'.repeat(500) }));
  });

  it('501 characters (pasted past maxlength) shows an error beside the bio and sends nothing', async () => {
    mount(baseUser({ bio: '' }));
    fireEvent.change(field('Bio'), { target: { value: 'x'.repeat(501) } });
    await userEvent.click(save());
    const msg = await screen.findByText('Bio must be 500 characters or fewer');
    expect(msg).toHaveAttribute('role', 'alert');
    expect(field('Bio')).toHaveAttribute('aria-invalid', 'true');
    expect(field('Bio').getAttribute('aria-describedby')).toBe(msg.id);
    expect(api.updateProfile).not.toHaveBeenCalled();
    expect(field('Full Name').value).toBe('Ada Lovelace'); // the rest of the form is untouched
  });

  it('whitespace-only bio is sent as an empty bio', async () => {
    api.updateProfile.mockResolvedValue({ user: baseUser({ bio: '' }) });
    mount();
    fireEvent.change(field('Bio'), { target: { value: '    ' } });
    await userEvent.click(save());
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledWith({ bio: '' }));
  });

  it('shows a server-side bio rejection next to the field', async () => {
    api.updateProfile.mockRejectedValue(axiosError(400, 'Bio must be 500 characters or fewer', 'bio'));
    mount();
    await userEvent.type(field('Bio'), '!');
    await userEvent.click(save());
    expect(await screen.findByText('Bio must be 500 characters or fewer')).toBeInTheDocument();
  });
});

describe('<ProfileSettingsPage /> avatar (PROF-01, PROF-06)', () => {
  const ok = () => {
    api.getAvatarUploadUrl.mockResolvedValue({ upload_url: 'https://storage.test/up', file_path: 'users/u1/avatars/1.png' });
  };

  it('uploads, saves the path, then shows the new photo and a success message', async () => {
    ok();
    api.updateProfile.mockResolvedValue({ user: baseUser({ avatar_url: 'https://storage.test/sign/users/u1/avatars/1.png?ttl=1' }) });
    mount();
    choosePhoto(png());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Avatar updated'));
    expect(api.updateProfile).toHaveBeenCalledWith({ avatar_url: 'users/u1/avatars/1.png' });
    expect(fetch).toHaveBeenCalledWith('https://storage.test/up', expect.objectContaining({ method: 'PUT' }));
    expect(screen.getByRole('img', { name: 'Ada Lovelace' })).toHaveAttribute('src', expect.stringContaining('storage.test/sign'));
  });

  it('when the profile update is rejected: shows the server sentence, no success, previous photo stays', async () => {
    ok();
    api.updateProfile.mockRejectedValue(axiosError(400, 'We could not read the uploaded photo. Please upload it again.', 'avatar_url'));
    mount(baseUser({ avatar_url: 'https://storage.test/sign/old.png' }));
    choosePhoto(png());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('We could not read the uploaded photo. Please upload it again.'));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringMatching(/status code/));
    expect(screen.getByRole('img', { name: 'Ada Lovelace' })).toHaveAttribute('src', 'https://storage.test/sign/old.png');
    expect(useAuthStore.getState().dbUser?.avatar_url).toBe('https://storage.test/sign/old.png');
  });

  it('a storage upload failure never reaches the profile update', async () => {
    ok();
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false });
    mount();
    choosePhoto(png());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Storage upload failed. Please try again.'));
    expect(api.updateProfile).not.toHaveBeenCalled();
  });

  it('refuses a non-image file before uploading anything', async () => {
    mount();
    choosePhoto(png('notes.pdf', 'application/pdf'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Choose a JPG, PNG or WebP image.'));
    expect(api.getAvatarUploadUrl).not.toHaveBeenCalled();
  });

  it('refuses a photo over 5MB before uploading anything', async () => {
    mount();
    choosePhoto(png('big.png', 'image/png', 6 * 1024 * 1024));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('That photo is larger than 5MB. Choose a smaller one.'));
    expect(api.getAvatarUploadUrl).not.toHaveBeenCalled();
  });

  it('ignores a second photo while one is uploading', async () => {
    ok();
    let release: (v: unknown) => void = () => {};
    api.updateProfile.mockReturnValue(new Promise((r) => { release = r; }));
    mount();
    choosePhoto(png('a.png'));
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalled());
    choosePhoto(png('b.png'));
    expect(api.getAvatarUploadUrl).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Change photo/ })).toBeDisabled();
    release({ user: baseUser() });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('accepts only JPG, PNG and WebP in the picker', () => {
    mount();
    expect(screen.getByLabelText('Choose profile photo')).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
  });
});
