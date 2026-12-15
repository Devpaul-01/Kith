import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The refresh-token cookie is SameSite=Strict, so the browser only keeps it when the API
// answers from the same site as the app. The app therefore calls /v1/* on its own origin
// and Vercel proxies that to the backend. This guards the rewrite that makes that work.
const config = JSON.parse(readFileSync(resolve(__dirname, '../../vercel.json'), 'utf8')) as {
  rewrites: { source: string; destination: string }[];
};

describe('vercel.json API proxy', () => {
  const apiIndex = config.rewrites.findIndex((r) => r.source === '/v1/:path*');
  const spaIndex = config.rewrites.findIndex((r) => r.destination === '/index.html');

  it('proxies /v1/* to the backend over https, keeping the path', () => {
    expect(apiIndex).toBeGreaterThanOrEqual(0);
    const { destination } = config.rewrites[apiIndex];
    expect(destination).toMatch(/^https:\/\/[^/]+\/v1\/:path\*$/);
  });

  it('is listed before the SPA catch-all, which would otherwise swallow API calls', () => {
    expect(spaIndex).toBeGreaterThanOrEqual(0);
    expect(apiIndex).toBeLessThan(spaIndex);
  });
});
