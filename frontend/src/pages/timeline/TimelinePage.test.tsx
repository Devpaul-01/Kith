import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';

const { service, toast } = vi.hoisted(() => ({
  service: { getTimeline: vi.fn(), update: vi.fn(), delete: vi.fn(), create: vi.fn(), getPhotoUploadUrl: vi.fn(), confirmPhoto: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/milestone.service', () => ({ milestoneService: service }));
vi.mock('@/lib/toast', () => ({ default: toast }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspace: () => ({ workspaceId: 'ws1' }) }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => true }));

import TimelinePage from './TimelinePage';

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  type: 'milestone', date: '2026-01-01', title: `Entry ${id}`, description: null, photos: [],
  reference_id: id, reference_type: 'milestone', milestone_type: 'wedding', ...extra,
});
const page = (items: unknown[], has_more = false) => ({
  items, has_more, next_cursor: { before_container: null, before_milestone: has_more ? '2026-01-01|last' : null },
});
const httpError = (status: number, message: string) => ({
  isAxiosError: true, message: `Request failed with status code ${status}`,
  response: { status, data: { error: { message } } },
});
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
    <TimelinePage />
  </QueryClientProvider>,
);
const pencil = () => screen.getByRole('button', { name: /edit milestone/i });

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { onlineManager.setOnline(true); });

describe('milestone type (TL-06)', () => {
  it('shows the real badge and a title-only edit sends only the title', async () => {
    service.getTimeline.mockResolvedValue(page([entry('a')]));
    service.update.mockResolvedValue({});
    show();
    expect(await screen.findByText(/Wedding/)).toBeTruthy();
    fireEvent.click(pencil());
    expect((screen.getByLabelText('Type') as HTMLSelectElement).value).toBe('wedding');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'New name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(service.update).toHaveBeenCalledWith('ws1', 'a', { title: 'New name' }));
  });

  it('sends the type when it is explicitly changed', async () => {
    service.getTimeline.mockResolvedValue(page([entry('a')]));
    service.update.mockResolvedValue({});
    show();
    await screen.findByText('Entry a');
    fireEvent.click(pencil());
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'birth' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(service.update).toHaveBeenCalledWith('ws1', 'a', { milestone_type: 'birth' }));
  });

  it('never assumes "custom" when the type is missing', async () => {
    service.getTimeline.mockResolvedValue(page([entry('a', { milestone_type: undefined })]));
    service.update.mockResolvedValue({});
    show();
    await screen.findByText('Entry a');
    expect(screen.queryByText(/Custom/)).toBeNull();
    fireEvent.click(pencil());
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(service.update).toHaveBeenCalledWith('ws1', 'a', { title: 'x' }));
  });
});

describe('edit dialog', () => {
  it('TL-19: cancelled changes do not come back, and Save without changes sends nothing', async () => {
    service.getTimeline.mockResolvedValue(page([entry('a')]));
    show();
    await screen.findByText('Entry a');
    fireEvent.click(pencil());
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'discard me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(pencil());
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Entry a');
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(service.update).not.toHaveBeenCalled();
  });

  it('TL-09: a blank title is stopped before the request', async () => {
    service.getTimeline.mockResolvedValue(page([entry('a')]));
    show();
    await screen.findByText('Entry a');
    fireEvent.click(pencil());
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(screen.getByText('Title is required')).toBeTruthy();
    expect(service.update).not.toHaveBeenCalled();
  });

  it('TL-23: a 404 closes the dialog and the stale card goes', async () => {
    service.getTimeline.mockResolvedValueOnce(page([entry('a')])).mockResolvedValue(page([]));
    service.update.mockRejectedValue(httpError(404, 'Milestone not found'));
    show();
    await screen.findByText('Entry a');
    fireEvent.click(pencil());
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(screen.queryByText('Entry a')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('This milestone no longer exists.');
  });

  it.each([
    [httpError(400, 'File type text/plain not allowed'), 'File type text/plain not allowed'],
    [httpError(500, 'relation "milestones" does not exist'), 'Failed to update milestone'],
    [{ isAxiosError: true, message: 'Network Error' }, 'We could not reach the server. Check your connection and try again.'],
  ])('TL-23: shows a safe message (%#)', async (error, message) => {
    service.getTimeline.mockResolvedValue(page([entry('a')]));
    service.update.mockRejectedValue(error);
    show();
    await screen.findByText('Entry a');
    fireEvent.click(pencil());
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
  });
});

describe('photos', () => {
  const photo = (url: string | null) => ({ url, name: 'p.png', size: 1, mime_type: 'image/png' });

  it('renders the signed URL, and a labelled placeholder when a photo cannot be served', async () => {
    service.getTimeline.mockResolvedValue(page([entry('a', { photos: [photo('https://s.example/p?token=1'), photo(null)] })]));
    show();
    expect((await screen.findByAltText('p.png') as HTMLImageElement).src).toBe('https://s.example/p?token=1');
    expect(screen.getByRole('img', { name: 'p.png: photo unavailable' })).toBeTruthy();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    fireEvent.click(screen.getByRole('button', { name: 'Open p.png' }));
    expect(open).toHaveBeenCalledWith('https://s.example/p?token=1', '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });
});

describe('loading, errors and pagination', () => {
  it('TL-17: an API failure is not shown as an empty timeline, and can be retried', async () => {
    service.getTimeline.mockRejectedValueOnce(httpError(500, 'boom')).mockResolvedValue(page([entry('a')]));
    show();
    expect(await screen.findByText("We couldn't load your timeline")).toBeTruthy();
    expect(screen.queryByText('No timeline events yet')).toBeNull();
    expect(screen.queryByText(/total events/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Entry a')).toBeTruthy();
  });

  it('TL-17: offline shows an offline message, not the empty state', async () => {
    onlineManager.setOnline(false);
    show();
    expect(await screen.findByText(/appear to be offline/)).toBeTruthy();
    expect(screen.queryByText('No timeline events yet')).toBeNull();
  });

  it('shows the empty state only for a successful empty response', async () => {
    service.getTimeline.mockResolvedValue(page([]));
    show();
    expect(await screen.findByText('No timeline events yet')).toBeTruthy();
  });

  it('TL-16: loads older pages with the cursor, without duplicates, with an honest count', async () => {
    service.getTimeline
      .mockResolvedValueOnce(page([entry('a'), entry('b')], true))
      .mockRejectedValueOnce(httpError(500, 'x'))
      .mockResolvedValueOnce(page([entry('b'), entry('c')]));
    show();
    await screen.findByText('Entry a');
    expect(screen.getByText(/2 events loaded/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    expect(await screen.findByText("We couldn't load older entries.")).toBeTruthy();
    expect(screen.getByText('Entry a')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    expect(await screen.findByText('Entry c')).toBeTruthy();
    expect(service.getTimeline).toHaveBeenLastCalledWith('ws1', { before_container: null, before_milestone: '2026-01-01|last' });
    expect(screen.getAllByText('Entry b')).toHaveLength(1);
    expect(screen.getByText(/3 total events/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull();
  });
});
