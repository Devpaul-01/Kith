import { execFileSync } from 'node:child_process';

/** Where the running stack is. The defaults match docs/e2e-local-setup.md. */
export const API_URL = process.env.E2E_API_URL || 'http://localhost:3000';
export const DATABASE_URL = process.env.E2E_DATABASE_URL || 'postgres://postgres@127.0.0.1:54322/kith_e2e';
export const REDIS_URL = process.env.E2E_REDIS_URL || 'redis://127.0.0.1:6379';

/** Reads persisted state directly, so a test can check more than the screen. Needs `psql`. */
export function sql(query: string, params: Record<string, string> = {}): string[][] {
  const variables = Object.entries(params).flatMap(([name, value]) => ['-v', `${name}=${value}`]);
  const out = execFileSync('psql', [DATABASE_URL, '-X', '-q', '-A', '-t', '-F', '\u001f', '-v', 'ON_ERROR_STOP=1', ...variables], {
    input: query,
    encoding: 'utf8',
  });
  const lines = out.split('\n');
  if (lines[lines.length - 1] === '') lines.pop(); // psql ends its output with a newline
  return lines.map((line) => line.split('\u001f'));
}

/** The first column of the first row ('' for SQL NULL), or null when there is no row. */
export function sqlValue(query: string, params: Record<string, string> = {}): string | null {
  return sql(query, params)[0]?.[0] ?? null;
}

function redis(...args: string[]): string {
  return execFileSync('redis-cli', ['-u', REDIS_URL, ...args], { encoding: 'utf8' });
}

/**
 * Sign-up and sign-in are limited to a few attempts a minute per address, and
 * the whole suite comes from one address. Only the limiter's keys are removed.
 */
export function clearRateLimits(): void {
  const keys = redis('--scan', '--pattern', 'rl:*').split('\n').filter(Boolean);
  if (keys.length) redis('del', ...keys);
}

/**
 * The backend's per-address request limit (200 a minute) also keeps a count in
 * its own memory, which clearing Redis cannot reset, and the whole suite comes
 * from one address. Rather than change the limiter, wait out the current window
 * when too little of it is left for a test.
 */
export async function waitForRequestBudget(minimum = 120): Promise<void> {
  const response = await fetch(`${API_URL}/health`);
  const remaining = Number(response.headers.get('ratelimit-remaining') ?? Number.NaN);
  const seconds = Number(response.headers.get('ratelimit-reset') ?? response.headers.get('retry-after') ?? 60);
  if (response.status !== 429 && !(remaining < minimum)) return;
  await new Promise((resolve) => setTimeout(resolve, (seconds + 1) * 1000));
}

export function assertLocalTestDatabase(): void {
  const url = new URL(DATABASE_URL);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.endsWith('_e2e')) {
    throw new Error('E2E runs only against a local database whose name ends in "_e2e".');
  }
}
