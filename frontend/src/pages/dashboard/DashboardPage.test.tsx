import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { ws } = vi.hoisted(() => ({ ws: { getDashboard: vi.fn(), getOverdueSummary: vi.fn() } }));
vi.mock('@/services/workspace.service', () => ({ workspaceService: new Proxy({}, { get: (_t, k) => (k === 'getDashboard' ? ws.getDashboard : ws.getOverdueSummary ?? (() => Promise.resolve({ data: { overdue_count: 0, overdue: [] } }))) }) }));
vi.mock('@/services/ledger.service', () => ({ ledgerService: {} }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspace: () => ({ workspaceId: 'ws-1', workspace: { id: 'ws-1', name: 'Home', base_currency: 'USD' } }) }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => true }));

import DashboardPage from './DashboardPage';

const dashboard = (over: Record<string, unknown> = {}) => ({
  workspace_summary: { member_count: 3, admin_count: 1, proxy_count: 0 },
  active_events: [], recurring_pools: [], recent_activity: [], unread_notification_count: 0, unread_activity_count: 0,
  // exactly the shapes dashboard.service.js builds
  pending_confirmations: [{ id: 'e1', contributor_name: 'Ada Obi', original_amount: 4500.6, original_currency: 'NGN', base_amount: 4500.6, created_at: new Date().toISOString(), status: 'proof_uploaded' }],
  upcoming_deadlines: [{ type: 'contribution', member_name: 'Bola Ade', title: '240 USD', container_name: 'Birthday', due_date: '2026-08-01', days_until: 2 }],
  ...over,
});

function mount(data: unknown) {
  ws.getDashboard.mockResolvedValue(data);
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><DashboardPage /></MemoryRouter></QueryClientProvider>);
}
beforeEach(() => { vi.clearAllMocks(); });

describe('<DashboardPage /> uses the fields the backend actually returns', () => {
  it('pending confirmations show the entry amount in its currency (the page read e.amount/e.currency, which do not exist)', async () => {
    mount(dashboard());
    expect(await screen.findByText('Ada Obi')).toBeInTheDocument();
    expect(screen.getByText(/₦4,500\.6/)).toBeInTheDocument();
    expect(screen.queryByText(/NaN|undefined/)).not.toBeInTheDocument(); // the old page rendered "undefinedNaN"
  });

  it('upcoming deadlines show the member and days left', async () => {
    mount(dashboard());
    expect(await screen.findByText('Bola Ade')).toBeInTheDocument();
    expect(screen.getByText('Birthday')).toBeInTheDocument();
    expect(screen.getByText('2d')).toBeInTheDocument();
  });

  it('a deadline with no due date shows no bogus "nulld" / "undefinedd"', async () => {
    mount(dashboard({ upcoming_deadlines: [{ type: 'contribution', member_name: 'Chi', title: '50 USD', container_name: 'Rent', due_date: null, days_until: null }] }));
    expect(await screen.findByText('Chi')).toBeInTheDocument();
    expect(screen.queryByText(/null|undefined/)).not.toBeInTheDocument();
  });
});
