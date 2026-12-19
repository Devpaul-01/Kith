import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/services/container.service', () => ({
  containerService: { get: vi.fn().mockResolvedValue({ container: { name: 'Reunion', status: 'active', enable_money: true, enable_tasks: false, container_type: 'event' } }) },
}));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspace: () => ({ workspaceId: 'ws1' }) }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => true }));

import { ContainerTabsFrame, buildContainerTabs } from './ContainerTabsFrame';

// E2E-12: opening the Ledger tab used to drop the event name and the tab bar.
describe('<ContainerTabsFrame />', () => {
  it('keeps the event title and tab bar around a sub-page, with that tab selected', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/app/containers/c1/ledger']}>
          <Routes>
            <Route path="/app/containers/:id/ledger" element={<ContainerTabsFrame><p>ledger body</p></ContainerTabsFrame>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByText('ledger body')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Reunion' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('href', '/app/containers/c1');
    expect(screen.getByRole('tab', { name: 'Ledger' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Participants' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Cycles' })).not.toBeInTheDocument();
  });
});

describe('buildContainerTabs', () => {
  it('shows only the tabs that apply', () => {
    const ids = (o: Parameters<typeof buildContainerTabs>[0]) => buildContainerTabs(o).map((t) => t.id);
    expect(ids({ moneyEnabled: false, tasksEnabled: false, isAdmin: false })).toEqual(['overview', 'summary']);
    expect(ids({ moneyEnabled: true, tasksEnabled: true, isAdmin: true, containerType: 'recurring' }))
      .toEqual(['overview', 'ledger', 'tasks', 'participants', 'cycles', 'summary']);
  });
});
