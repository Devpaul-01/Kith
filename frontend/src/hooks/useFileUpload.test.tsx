import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const { toast } = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));

import { useFileUpload } from './useFileUpload';

const file = new File(['x'], 'me.png', { type: 'image/png' });
const axiosError = (status: number, message: string) => ({
  isAxiosError: true, message: 'Request failed with status code ' + status,
  response: { status, data: { error: { code: 'VALIDATION_FAILED', message } } },
});

beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true })); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('useFileUpload (PROF-01: errors people can read)', () => {
  it('uploads, then confirms, and returns the path', async () => {
    const getUrl = vi.fn().mockResolvedValue({ upload_url: 'https://up', file_path: 'users/u/avatars/1.png' });
    const confirm = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useFileUpload());
    let out: unknown;
    await act(async () => { out = await result.current.uploadFile(getUrl, confirm, file); });
    expect(out).toEqual({ file_path: 'users/u/avatars/1.png' });
    expect(confirm).toHaveBeenCalledWith('users/u/avatars/1.png', 'me.png');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows the server's sentence, not the raw axios text, when the confirm step is rejected", async () => {
    const getUrl = vi.fn().mockResolvedValue({ upload_url: 'https://up', file_path: 'p' });
    const confirm = vi.fn().mockRejectedValue(axiosError(400, 'We could not read the uploaded photo. Please upload it again.'));
    const { result } = renderHook(() => useFileUpload());
    let out: unknown;
    await act(async () => { out = await result.current.uploadFile(getUrl, confirm, file); });
    expect(out).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('We could not read the uploaded photo. Please upload it again.');
  });

  it('never shows "Request failed with status code"', async () => {
    const getUrl = vi.fn().mockRejectedValue({ isAxiosError: true, message: 'Request failed with status code 500', response: { status: 500, data: {} } });
    const { result } = renderHook(() => useFileUpload());
    await act(async () => { await result.current.uploadFile(getUrl, vi.fn(), file); });
    expect(toast.error).toHaveBeenCalledWith('Could not save the file. Please try again.');
  });

  it('reports a storage failure and does not call confirm', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false });
    const confirm = vi.fn();
    const { result } = renderHook(() => useFileUpload());
    await act(async () => { await result.current.uploadFile(vi.fn().mockResolvedValue({ upload_url: 'u', file_path: 'p' }), confirm, file); });
    expect(confirm).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Storage upload failed. Please try again.');
  });

  it('turns an interrupted upload (network error) into a plain sentence', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new TypeError('Failed to fetch'));
    const confirm = vi.fn();
    const { result } = renderHook(() => useFileUpload());
    await act(async () => { await result.current.uploadFile(vi.fn().mockResolvedValue({ upload_url: 'u', file_path: 'p' }), confirm, file); });
    expect(confirm).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Upload failed. Check your connection and try again.');
    expect(result.current.uploading).toBe(false);
  });
});
