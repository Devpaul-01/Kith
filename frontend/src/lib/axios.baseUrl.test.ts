import { describe, it, expect, vi, afterEach } from 'vitest';

// import.meta.env is typed read-only; the test needs to unset and restore the variable.
const env = import.meta.env as Record<string, string | undefined>;
const original = env.VITE_API_BASE_URL;

afterEach(() => {
  vi.unstubAllEnvs();
  if (original === undefined) delete env.VITE_API_BASE_URL;
  else env.VITE_API_BASE_URL = original;
  vi.resetModules();
});

async function loadApi() {
  vi.resetModules();
  return (await import('./axios')).api;
}

describe('api base URL', () => {
  it('uses the configured URL when one is set (local development)', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:3000');
    expect((await loadApi()).defaults.baseURL).toBe('http://localhost:3000');
  });

  it('calls the app\'s own origin when the URL is empty (production through the Vercel proxy)', async () => {
    vi.stubEnv('VITE_API_BASE_URL', '');
    expect((await loadApi()).defaults.baseURL).toBeUndefined();
  });

  it('calls the app\'s own origin when the URL is not set at all', async () => {
    delete env.VITE_API_BASE_URL;
    expect((await loadApi()).defaults.baseURL).toBeUndefined();
  });

  it('still sends cookies with requests', async () => {
    vi.stubEnv('VITE_API_BASE_URL', '');
    expect((await loadApi()).defaults.withCredentials).toBe(true);
  });
});
