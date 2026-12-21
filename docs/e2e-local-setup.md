# Running the Playwright E2E suite locally

The suite in `frontend/e2e/` drives the real frontend in a real browser against
the real backend, a real Postgres database and a real Redis. Sign-up and
sign-in go through the actual forms and the actual auth flow. Nothing in it
mocks an API response.

The one thing that is stood in for is the language model (Groq): see
"What is not real" below.

## What you need

- Node 20+, Postgres 16 (server and `psql`), `redis-server` and `redis-cli`
- Chromium. If Playwright's own download is blocked, point
  `PLAYWRIGHT_CHROMIUM_PATH` at any Chromium binary; otherwise run
  `npx playwright install chromium` once.

The tests read the database with `psql` and clear rate-limit keys with
`redis-cli`, so both must be on `PATH`.

## 1. A local Supabase-compatible API in front of Postgres

The app talks to Supabase (auth + REST). Locally,
[`@supabase/lite`](https://www.npmjs.com/package/@supabase/lite) provides those
two APIs on top of an ordinary Postgres server.

```bash
# A Postgres server on port 54322 with an empty database
initdb -D ./pgdata && pg_ctl -D ./pgdata -o "-p 54322 -c listen_addresses=127.0.0.1" start
createdb -h 127.0.0.1 -p 54322 -U postgres kith_e2e

# The API layer
mkdir e2e-local && cd e2e-local
npm init -y && npm install @supabase/lite@0.11.0
npx lite init                     # writes ./supabase and ./.env with fresh local keys
```

In `e2e-local/supabase/config.toml` set the database to your server instead of
the embedded one:

```toml
[db]
driver = "postgres"
url = "postgres://postgres@127.0.0.1:54322/kith_e2e"
```

Start it once so it creates its `auth` schema, then load the app schema and
the test adapter (section 4), and restart it:

```bash
npx lite start &                                    # http://127.0.0.1:54321
psql postgres://postgres@127.0.0.1:54322/kith_e2e -v ON_ERROR_STOP=1 -f ../migrations/001_schema.sql
psql postgres://postgres@127.0.0.1:54322/kith_e2e -v ON_ERROR_STOP=1 -f ../frontend/e2e/support/local-db-adapter.sql
# stop and start `lite` again
```

The embedded `pglite` driver is not used: it does not ship `pg_trgm`, which the
schema needs.

The keys `lite init` writes to `e2e-local/.env` are local-only. Do not reuse
them anywhere else, and do not commit them.

## 2. Backend

Create `backend/.env` from `backend/.env.example` with:

```
NODE_ENV=development
PORT=3000
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_ANON_KEY=<publishable key from e2e-local/.env>
SUPABASE_SERVICE_ROLE_KEY=<secret key from e2e-local/.env>
REDIS_URL=redis://127.0.0.1:6379
FRONTEND_URL=http://localhost:5173
GROQ_API_KEY=test-key-not-used        # the scripted model answers instead
GROQ_MODEL=scripted-test-model        # required by the provider, any value works
AGENT_PROVIDERS=groq                  # the default providers are Gemini and Mistral; without this every chat returns 503
```

Start it with the test-only preloads (section 4). Both refuse to load when
`NODE_ENV=production`, and the database one refuses any non-local database URL:

```bash
cd backend
NODE_OPTIONS="--require ../frontend/e2e/support/local-db-adapter.cjs --require ../frontend/e2e/support/scripted-model.cjs" \
  node src/start-all.js
curl localhost:3000/health          # {"status":"ok","db":"connected","redis":"connected",...}
```

## 3. Frontend and tests

```bash
cd frontend
VITE_API_BASE_URL=http://localhost:3000 \
VITE_SUPABASE_URL=http://127.0.0.1:54321 \
VITE_SUPABASE_ANON_KEY=<publishable key> \
  npx vite --port 5173 --strictPort &

npx playwright test                       # everything (desktop + phone projects)
npx playwright test e2e/ledger.spec.ts    # one file
npx playwright test --project=mobile      # phone-sized screens only (Pixel 7, 390x844)
```

Optional variables: `E2E_BASE_URL`, `E2E_API_URL`, `E2E_DATABASE_URL`
(default `postgres://postgres@127.0.0.1:54322/kith_e2e`), `E2E_REDIS_URL`,
`E2E_KEEP_DATA=1` (keep the data after the run, to inspect it).

Setup refuses to run unless the database is local, and the run's data is
removed at the end by truncating that dedicated database. Every test creates
its own users and workspace, so tests do not depend on each other.

Failures keep a screenshot and a trace under `frontend/test-results/`
(`npx playwright show-trace <trace.zip>`).

### The suite is slow on purpose

The API limits each address to 200 requests a minute (and sign-in to 5), and
the whole suite comes from one address. The backend also keeps its own count in
memory, which clearing Redis cannot reset. `e2e/support/env.ts` therefore waits
for the window to reset when fewer than 120 requests remain, instead of
changing the limits. Expect the full suite to take about 15–20 minutes.

## 4. What is not real

These exist only for test runs and are never loaded by the app itself.

- **Language model.** `e2e/support/scripted-model.cjs` answers requests to
  Groq's chat endpoint from fixed rules. It only decides which tool to call;
  the tool then runs for real against the real database. Tests therefore show
  that the page, stream, approval flow, permissions and saved state work. They
  say nothing about how the live model behaves.
- **Database stand-in differences.** `@supabase/lite` 0.11.0 differs from
  PostgREST in three places, handled without changing app code:
  `local-db-adapter.cjs` names the one relationship used for the
  `workspaces` embed and rewrites timestamps to ISO 8601, and
  `local-db-adapter.sql` unwraps jsonb RPC arguments that the stand-in encodes
  twice. None of the three has been checked against a real PostgREST server.
  A passing run does not prove them.
- **Google sign-in** and other OAuth providers are not exercised.

## Using the unit and integration tests instead

`docker-compose.test.yml` suits the backend's own integration tests. It has no
auth service, so it cannot run this suite.

If Playwright reports that its Chromium build is missing, point it at an installed one with
`PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome`.
