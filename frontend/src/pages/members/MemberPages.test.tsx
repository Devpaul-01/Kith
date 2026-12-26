// Audit F-11, F-12, F-13, F-16, F-17, F-18, F-19: what the member screens show.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MemberListPage from './MemberListPage';
import MemberDetailPage from './MemberDetailPage';
import MemberEngagementPage from './MemberEngagementPage';
import { ProfileHistoryTab } from '@/components/members/ProfileHistoryTab';
import { ContributionSummaryTab } from '@/components/members/ContributionSummaryTab';
import { memberService } from '@/services/member.service';
import { useWorkspaceStore } from '@/store/workspaceStore';
import showToast from '@/lib/toast';
import { formatDate } from '@/utils/date';
import type { WorkspaceMember } from '@/types/models';

vi.mock('@/services/member.service', () => ({
  memberService: {
    list: vi.fn(), get: vi.fn(), delete: vi.fn(), getEngagement: vi.fn(), getProfileHistory: vi.fn(), getContributionSummary: vi.fn(),
  },
}));
vi.mock('@/lib/toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const service = vi.mocked(memberService);

const member = (over: Partial<WorkspaceMember> = {}): WorkspaceMember => ({
  id: 'm-2', user_id: 'u-2', workspace_id: 'ws-1', display_name: 'Bola Obi', role: 'member',
  is_proxy: false, is_active: true, created_at: '2026-01-15T12:00:00Z', updated_at: '2026-02-01T00:00:00Z', ...over,
});

const httpError = (status: number, message: string) => ({ status, response: { status, data: { error: { message } } } });

function mount(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/app/members" element={<MemberListPage />} />
          <Route path="/app/members/engagement" element={<MemberEngagementPage />} />
          <Route path="/app/members/:id" element={<MemberDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const signIn = (role: 'admin' | 'member') =>
  useWorkspaceStore.setState({ activeWorkspaceId: 'ws-1', member: member({ id: 'me', role }), lostAccess: false });

beforeEach(() => {
  vi.clearAllMocks();
  signIn('admin');
});

describe('member list', () => {
  const listed = [member(), member({ id: 'm-3', display_name: 'Chidi Obi', is_active: false })];

  it('shows the workspace totals (F-16)', async () => {
    service.list.mockResolvedValue({ members: listed, meta: { total: 2, admins_count: 1, proxy_count: 0, active_count: 1 } } as never);
    mount('/app/members');
    expect(await screen.findByText('2 total · 1 admins · 0 proxies · 1 active')).toBeInTheDocument();
  });

  it('marks deactivated members (F-17)', async () => {
    service.list.mockResolvedValue({ members: listed } as never);
    mount('/app/members');
    const row = await screen.findByRole('link', { name: /Chidi Obi/ });
    expect(row).toHaveTextContent('Inactive');
    expect(screen.getByRole('link', { name: /Bola Obi/ })).not.toHaveTextContent('Inactive');
  });

  it('opens a member from the keyboard (F-19)', async () => {
    service.list.mockResolvedValue({ members: [member()] } as never);
    service.get.mockResolvedValue({ member: member() } as never);
    mount('/app/members');
    const row = await screen.findByRole('link', { name: /Bola Obi/ });
    expect(row).toHaveAttribute('href', '/app/members/m-2');
    row.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Bola Obi' })).toBeInTheDocument();
  });

  it('does not tell someone whose request failed to invite their first member (F-18)', async () => {
    service.list.mockRejectedValue(httpError(500, 'Something went wrong'));
    mount('/app/members');
    expect(await screen.findByText("Couldn't load members")).toBeInTheDocument();
    expect(screen.queryByText(/no members found/i)).not.toBeInTheDocument();
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('ws-1');
  });

  it('leaves a workspace the user has been removed from (F-18)', async () => {
    service.list.mockRejectedValue(httpError(404, 'Workspace not found'));
    mount('/app/members');
    await waitFor(() => expect(useWorkspaceStore.getState().activeWorkspaceId).toBeNull());
    expect(useWorkspaceStore.getState().lostAccess).toBe(true);
  });
});

describe('member detail', () => {
  const open = (m: WorkspaceMember, admins: WorkspaceMember[] = []) => {
    service.get.mockResolvedValue({ member: m } as never);
    service.list.mockResolvedValue({ members: admins } as never);
    return mount(`/app/members/${m.id}`);
  };

  it('shows the join date a fellow member is allowed to see (F-11)', async () => {
    signIn('member');
    // The peer view has joined_at and no created_at.
    open({ ...member(), joined_at: '2026-03-10T12:00:00Z', created_at: undefined as never });
    expect(await screen.findByText(formatDate('2026-03-10T12:00:00Z'))).toBeInTheDocument();
    expect(screen.queryByText(/invalid date/i)).not.toBeInTheDocument();
  });

  it('shows the date of birth as the calendar day stored (F-13)', async () => {
    open(member({ date_of_birth: '1990-05-14' }));
    expect(await screen.findByText('May 14, 1990')).toBeInTheDocument();
  });

  it("names a proxy's manager without the edit form having been opened (F-12)", async () => {
    open(member({ user_id: null, is_proxy: true, proxy_managed_by: 'x', proxy_manager: { display_name: 'Auntie K', status: 'inactive' } }));
    expect(await screen.findByText('Auntie K')).toBeInTheDocument();
    expect(screen.getByText('(inactive)')).toBeInTheDocument();
    expect(screen.queryByText('Unknown')).not.toBeInTheDocument();
  });

  it('knows about the last admin as soon as the page loads (F-12)', async () => {
    const only = member({ role: 'admin' });
    open(only, [only, member({ id: 'm-9', role: 'admin', user_id: null })]);
    await userEvent.click(await screen.findByTitle('Remove member'));
    expect(await screen.findByText(/this is the last admin/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Member' })).toBeDisabled();
  });

  it('reports a refused removal and never claims success', async () => {
    service.delete.mockRejectedValue(httpError(409, 'This member still has records that refer to them.'));
    open(member());
    await userEvent.click(await screen.findByTitle('Remove member'));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Member' }));
    await waitFor(() => expect(showToast.error).toHaveBeenCalledWith('This member still has records that refer to them.'));
    expect(showToast.success).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Bola Obi' })).toBeInTheDocument();
  });

  it('separates a missing member from a failed request', async () => {
    service.get.mockRejectedValue(httpError(500, 'Something went wrong'));
    service.list.mockResolvedValue({ members: [] } as never);
    mount('/app/members/m-2');
    expect(await screen.findByText(/couldn't load this member/i)).toBeInTheDocument();
  });
});

describe('engagement and history', () => {
  it('links each name, so the report works from the keyboard (F-19)', async () => {
    service.getEngagement.mockResolvedValue({ members: [{
      member_id: 'm-2', display_name: 'Bola Obi', last_activity: '2026-03-10T12:00:00Z',
      confirmed_contributions_count: 1, pending_contributions_count: 0, overdue_count: 0, engagement_level: 'active',
    }] } as never);
    mount('/app/members/engagement');
    expect(await screen.findByRole('link', { name: 'Bola Obi' })).toHaveAttribute('href', '/app/members/m-2');
    expect(screen.getByText(formatDate('2026-03-10T12:00:00Z'))).toBeInTheDocument();
  });

  it('shows dates of birth in the history as calendar days (F-13)', async () => {
    service.getProfileHistory.mockResolvedValue({ history: [{
      id: 'h-1', workspace_member_id: 'm-2', changed_by: 'me', changed_at: '2026-03-10T12:00:00Z',
      field_name: 'date_of_birth', old_value: '1990-05-14', new_value: '1991-01-01', change_source: 'admin',
    }] } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProfileHistoryTab workspaceId="ws-1" memberId="m-2" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('May 14, 1990')).toBeInTheDocument();
    expect(screen.getByText('Jan 1, 1991')).toBeInTheDocument();
  });
});

describe('member detail tabs when the request fails (F-18)', () => {
  const show = (tab: React.ReactElement) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{tab}</QueryClientProvider>,
  );

  it('does not report an empty history, and can retry', async () => {
    service.getProfileHistory.mockRejectedValueOnce(httpError(500, 'boom')).mockResolvedValue({ history: [] } as never);
    show(<ProfileHistoryTab workspaceId="ws-1" memberId="m-2" />);
    expect(await screen.findByText("Couldn't load the profile history.")).toBeInTheDocument();
    expect(screen.queryByText(/no profile changes/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/no profile changes/i)).toBeInTheDocument();
  });

  it('does not report missing contributions when the request failed', async () => {
    service.getContributionSummary.mockRejectedValue(httpError(500, 'boom'));
    show(<ContributionSummaryTab workspaceId="ws-1" memberId="m-2" />);
    expect(await screen.findByText("Couldn't load contributions.")).toBeInTheDocument();
    expect(screen.queryByText(/no contribution data/i)).not.toBeInTheDocument();
  });

  it('tells a fellow member the payments are private instead of offering a retry', async () => {
    service.getContributionSummary.mockRejectedValue(httpError(403, 'Forbidden'));
    show(<ContributionSummaryTab workspaceId="ws-1" memberId="m-2" />);
    expect(await screen.findByText(/only admins and this member/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
