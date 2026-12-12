// router/AdminRoute.test.tsx
//
// Gates the workspace admin-only screens (settings, member management,
// etc.) behind the current member's role. Previously untested — this is
// the one guard where getting it wrong means a non-admin member can
// reach admin-only screens, so it's worth a direct, isolated test of
// just the true/false branches rather than only covering it indirectly
// through page-level tests.
//
// useIsAdmin is mocked directly rather than driving the underlying
// workspaceStore, since AdminRoute's only real logic is "trust whatever
// this hook returns" — testing that trust, not useIsAdmin's own
// role-comparison logic (which belongs in its own test if useIsAdmin
// grows more branches later).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AdminRoute } from './AdminRoute';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { workspaceService } from '@/services/workspace.service';

vi.mock('@/hooks/useIsAdmin', () => ({
  useIsAdmin: vi.fn(),
}));

vi.mock('@/services/workspace.service', () => ({
  workspaceService: { get: vi.fn() },
}));

const mockedUseIsAdmin = vi.mocked(useIsAdmin);
const mockedGet = vi.mocked(workspaceService.get);

function setMember(member: object | null) {
  useWorkspaceStore.setState({ activeWorkspaceId: 'ws-1', member: member as never });
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<AdminRoute />}>
          <Route path="/app/workspace/settings" element={<div>Admin Settings</div>} />
        </Route>
        <Route path="/app/dashboard" element={<div>Dashboard Content</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('AdminRoute', () => {
  beforeEach(() => {
    mockedUseIsAdmin.mockReset();
    mockedGet.mockReset();
    setMember({ id: 'm-1', role: 'admin' });
  });

  it('renders the admin-only content when the current member is an admin', () => {
    mockedUseIsAdmin.mockReturnValue(true);

    renderAt('/app/workspace/settings');

    expect(screen.getByText('Admin Settings')).toBeInTheDocument();
  });

  it('redirects a non-admin member to the dashboard, never rendering the admin content', () => {
    mockedUseIsAdmin.mockReturnValue(false);

    renderAt('/app/workspace/settings');

    expect(screen.getByText('Dashboard Content')).toBeInTheDocument();
    expect(screen.queryByText('Admin Settings')).not.toBeInTheDocument();
  });

  it('waits for the membership after a page reload instead of redirecting a real admin', async () => {
    setMember(null);
    mockedUseIsAdmin.mockImplementation(() => useWorkspaceStore.getState().member?.role === 'admin');
    mockedGet.mockResolvedValue({ workspace: { id: 'ws-1' }, current_member: { id: 'm-1', role: 'admin' } } as never);

    renderAt('/app/workspace/settings');

    expect(screen.queryByText('Dashboard Content')).not.toBeInTheDocument();
    expect(await screen.findByText('Admin Settings')).toBeInTheDocument();
  });

  it('sends the user to the dashboard if the membership cannot be loaded', async () => {
    setMember(null);
    mockedUseIsAdmin.mockReturnValue(false);
    mockedGet.mockRejectedValue(new Error('403'));

    renderAt('/app/workspace/settings');

    expect(await screen.findByText('Dashboard Content')).toBeInTheDocument();
  });
});
