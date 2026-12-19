import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const getUrl = vi.fn();
const complete = vi.fn();
vi.mock('@/services/container.service', () => ({
  containerService: {
    getOutcomeFileUploadUrl: (...a: unknown[]) => getUrl(...a),
    complete: (...a: unknown[]) => complete(...a),
  },
}));
vi.mock('@/lib/toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { CompleteContainerModal } from './ContainerDetailPage';

const png = new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' });

function renderModal() {
  const onSuccess = vi.fn();
  const utils = render(
    <MemoryRouter>
      <CompleteContainerModal open onClose={() => {}} workspaceId="ws1" containerId="c1" onSuccess={onSuccess} />
    </MemoryRouter>
  );
  return { ...utils, onSuccess };
}

// E2E-07: one failed upload used to leave Complete disabled and the file un-removable.
describe('<CompleteContainerModal /> failed upload recovery (E2E-07)', () => {
  beforeEach(() => {
    getUrl.mockReset().mockResolvedValue({ upload_url: 'https://storage.example/put', file_path: 'workspaces/ws1/outcome/c1/a.png' });
    complete.mockReset().mockResolvedValue({});
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  async function attachAndFail() {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 500 }).mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    const view = renderModal();
    await userEvent.upload(document.querySelector('input[type=file]') as HTMLInputElement, png);
    await userEvent.click(screen.getByRole('button', { name: /complete container/i }));
    await screen.findByText('Failed');
    return { ...view, fetchMock };
  }

  it('lets the person remove the failed file and complete without it', async () => {
    await attachAndFail();
    const complete_btn = screen.getByRole('button', { name: /complete container/i });
    expect(complete_btn).toBeEnabled();

    await userEvent.click(screen.getByRole('button', { name: /remove photo\.png/i }));
    expect(screen.queryByText('photo.png')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /complete container/i }));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0][3]).toEqual([]);
  });

  it('retries the failed upload when Complete is pressed again', async () => {
    const { onSuccess, fetchMock } = await attachAndFail();
    await userEvent.click(screen.getByRole('button', { name: /complete container/i }));

    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[0][3]).toHaveLength(1);
    expect(complete.mock.calls[0][3][0].path).toBe('workspaces/ws1/outcome/c1/a.png');
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  });
});
