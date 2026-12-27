import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadIntoMemory, putToSignedUrl } from './upload';

// jsdom's File has no arrayBuffer(), so stand in for the parts the helper uses.
const file = (read = async () => new ArrayBuffer(3)) => ({ type: 'image/jpeg', arrayBuffer: read }) as unknown as File;

afterEach(() => { vi.unstubAllGlobals(); });

describe('putToSignedUrl', () => {
  it('retries once after a dropped connection', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('x')).mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await putToSignedUrl('https://s/u', file());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('accepts "already exists" on the retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('x'))
      .mockResolvedValue({ ok: false, text: async () => 'The resource already exists' }));
    await expect(putToSignedUrl('https://s/u', file())).resolves.toBeUndefined();
  });

  it('names the cause when the phone refuses to read a file', async () => {
    const unreadable = { name: 'a.jpg', type: 'image/jpeg', arrayBuffer: async () => { throw new DOMException('x', 'NotReadableError'); } };
    await expect(loadIntoMemory(unreadable as unknown as File)).rejects.toThrow(/would not let Kith read/);
  });
});
