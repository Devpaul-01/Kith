import { assertLocalTestDatabase, clearRateLimits, sql } from './env';

/**
 * Removes the run's data. Every test creates its own users and workspaces, and
 * the database is dedicated to these runs. TRUNCATE is used because confirmed
 * ledger entries cannot be deleted row by row. Set E2E_KEEP_DATA=1 to inspect.
 */
export default async function globalTeardown() {
  if (process.env.E2E_KEEP_DATA) return;
  assertLocalTestDatabase();
  sql(`
    truncate public.workspaces, public.users cascade;
    delete from auth.users where email like '%@e2e.kith.test' or email like '%@example.test';
  `);
  clearRateLimits();
}
