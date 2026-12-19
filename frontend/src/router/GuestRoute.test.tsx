import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { GuestRoute } from './GuestRoute';
import { useAuthStore } from '@/store/authStore';

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<GuestRoute />}>
          <Route path="/login" element={<p>login form</p>} />
          <Route path="/signup" element={<p>signup form</p>} />
        </Route>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useAuthStore.getState().clear();
});

describe('<GuestRoute />', () => {
  it('shows the login form to someone who is signed out', () => {
    renderAt('/login');

    expect(screen.getByText('login form')).toBeInTheDocument();
  });

  it.each(['/login', '/signup'])('sends a signed-in user from %s straight to the app', (path) => {
    useAuthStore.setState({ session: { access_token: 'tok', expires_in: 3600 }, hasSession: true });
    renderAt(path);

    expect(screen.getByTestId('where')).toHaveTextContent('/app/dashboard');
    expect(screen.queryByText('login form')).not.toBeInTheDocument();
  });

  it('does not hijack the page when the session appears while it is open (login sets it mid-flow)', () => {
    renderAt('/login');

    act(() => useAuthStore.setState({ session: { access_token: 'tok', expires_in: 3600 }, hasSession: true }));

    expect(screen.getByText('login form')).toBeInTheDocument();
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
  });
});
