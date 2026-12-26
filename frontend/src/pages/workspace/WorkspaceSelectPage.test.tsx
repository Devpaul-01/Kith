// Audit F-18: someone who was removed is told why they are back at the workspace list.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import WorkspaceSelectPage from './WorkspaceSelectPage';
import { useWorkspaceStore } from '@/store/workspaceStore';

vi.mock('@/services/workspace.service', () => ({ workspaceService: { list: vi.fn().mockResolvedValue({ memberships: [] }) } }));

const mount = () => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><WorkspaceSelectPage /></MemoryRouter>
  </QueryClientProvider>,
);

describe('<WorkspaceSelectPage />', () => {
  it('explains a lost workspace', () => {
    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-1', lostAccess: false });
    useWorkspaceStore.getState().leaveLostWorkspace('ws-1');
    mount();
    expect(screen.getByRole('alert')).toHaveTextContent(/no longer have access/i);
  });

  it('says nothing otherwise, and ignores a stale answer about another workspace', () => {
    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-2', lostAccess: false });
    useWorkspaceStore.getState().leaveLostWorkspace('ws-1');
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('ws-2');
    mount();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
