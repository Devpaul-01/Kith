import { API_URL, assertLocalTestDatabase, clearRateLimits, sql } from './env';

/** Fails the run early, and clearly, when part of the stack is not up. */
export default async function globalSetup() {
  assertLocalTestDatabase();
  const health = await fetch(`${API_URL}/health`).then((r) => r.json());
  if (health.db !== 'connected' || health.redis !== 'connected') {
    throw new Error(`The API is not healthy: ${JSON.stringify(health)}`);
  }
  const web = await fetch(process.env.E2E_BASE_URL || 'http://localhost:5173');
  if (!web.ok) throw new Error(`The web app answered ${web.status}`);
  sql('select 1 from public.workspaces limit 1;');
  clearRateLimits();
}
