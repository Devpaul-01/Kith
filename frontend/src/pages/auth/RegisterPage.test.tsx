import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { auth } = vi.hoisted(() => ({ auth: { register: vi.fn(), getMe: vi.fn() } }));
vi.mock('@/services/auth.service', () => ({ authService: auth }));

import RegisterPage from './RegisterPage';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
      <MemoryRouter initialEntries={['/register']}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function finishSetup() {
  await userEvent.type(screen.getByLabelText('Full name'), 'Chi Okafor');
  await userEvent.type(screen.getByLabelText('Country'), 'Nigeria');
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.getState().clear();
  useWorkspaceStore.getState().clear();
  auth.register.mockResolvedValue({ user: { id: 'u1' } });
});

describe('<RegisterPage /> profile setup', () => {
  it('starts workspace creation for a new account', async () => {
    auth.getMe.mockResolvedValue({ user: { id: 'u1' }, memberships: [] });
    mount();

    await finishSetup();

    expect(await screen.findByTestId('where')).toHaveTextContent('/workspace/create');
    expect(auth.register).toHaveBeenCalledWith({ full_name: 'Chi Okafor', country_of_residence: 'Nigeria' });
  });

  it('resumes an invite that was opened before signing in', async () => {
    localStorage.setItem('pendingInviteToken', 'abc123');
    auth.getMe.mockResolvedValue({ user: { id: 'u1' }, memberships: [] });
    mount();

    await finishSetup();

    expect(await screen.findByTestId('where')).toHaveTextContent('/invite/abc123');
    expect(localStorage.getItem('pendingInviteToken')).toBeNull();
  });
});
