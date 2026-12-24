# Profile Settings browser tests

Real frontend (production build), real API, real Postgres through PostgREST and real Redis.
Supabase **Auth and Storage are a local stand-in** (`harness/supabase-standin.cjs`), so these
tests say nothing about GoTrue or Supabase Storage behaviour.

Needs locally: PostgreSQL (with `psql`), Redis, the [PostgREST](https://github.com/PostgREST/postgrest/releases) binary.
The harness drops and recreates the `kith_e2e` database, and refuses any other target than a local `*_e2e` database.

```bash
cd backend && npm ci && cd ../frontend && npm ci
POSTGREST_BIN=/path/to/postgrest npx playwright test -c playwright.profile.config.ts
```

Optional: `E2E_DATABASE_URL` (default `postgres://postgres:test@localhost:5432/kith_e2e`),
`E2E_REDIS_URL` (default `redis://localhost:6379/3`), `PLAYWRIGHT_CHROMIUM_PATH`.
