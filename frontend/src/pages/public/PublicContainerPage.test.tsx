import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/services/public.service', () => ({
  publicService: {
    getPublicContainer: vi.fn().mockResolvedValue({
      name: 'Naming ceremony', budget_target: 200000, total_confirmed_base: 50000, progress_pct: 25, budget_currency: 'NGN',
      contributors: [
        { display_name: 'Ada Obi', status: 'paid' },
        { display_name: 'Tunde Bello', status: 'pending' },
      ],
    }),
  },
}));

import PublicContainerPage from './PublicContainerPage';

// E2E-04b: the API field is `budget_currency`; the page read `currency`, so it always showed "$".
describe('PublicContainerPage currency (E2E-04b)', () => {
  it('shows the event currency from budget_currency, not a hard-coded dollar', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/event/tok']}>
          <Routes><Route path="/event/:publicToken" element={<PublicContainerPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const collected = await screen.findByText(/50,000/);
    expect(collected.textContent).not.toMatch(/\$/);
    expect(collected.textContent).toMatch(/200,000/);
  });
});

// The API returns `contributors` when public_show_names is on; the page used to ignore them.
describe('PublicContainerPage contributors', () => {
  it('lists contributor names with their paid/pending status', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/event/tok']}>
          <Routes><Route path="/event/:publicToken" element={<PublicContainerPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(await screen.findByText('Ada Obi')).toBeTruthy();
    expect(screen.getByText('Tunde Bello')).toBeTruthy();
    expect(screen.getByText('Paid')).toBeTruthy();
    expect(screen.getByText('Pending')).toBeTruthy();
  });
});

describe('PublicContainerPage contributor pictures', () => {
  it("asks the API for each contributor's own picture, and shows initials without one", async () => {
    const { publicService } = await import('@/services/public.service');
    vi.mocked(publicService.getPublicContainer).mockResolvedValueOnce({
      name: 'Naming ceremony',
      contributors: [
        { display_name: 'Ada Obi', status: 'paid', avatar_path: '/v1/public/containers/tok/avatars/p1?v=abc' },
        { display_name: 'Tunde Bello', status: 'pending' },
      ],
    } as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/event/tok']}>
          <Routes><Route path="/event/:publicToken" element={<PublicContainerPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const row = (await screen.findByText('Ada Obi')).closest('li')!;
    expect(row.querySelector('img')!.getAttribute('src')).toMatch(/\/v1\/public\/containers\/tok\/avatars\/p1\?v=abc$/);
    const other = screen.getByText('Tunde Bello').closest('li')!;
    expect(other.querySelector('img')).toBeNull();
    expect(other.textContent).toContain('TB');
  });
});
