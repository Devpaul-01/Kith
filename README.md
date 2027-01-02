# Kith — Family Financial & Coordination Platform

![CI](https://github.com/Devpaul-01/Kith/actions/workflows/test.yml/badge.svg)

**Live demo:** https://kith-self.vercel.app · [Architecture](ARCHITECTURE.md) · [Product Overview](PRODUCT_OVERVIEW.md)

Kith is a family coordination platform for managing shared money, responsibilities, and recurring obligations in one place. It replaces the group chat, the spreadsheet, and the person who has to remember to open this month's rent pool with structured family **workspaces**, a trustworthy financial **ledger**, automated **recurring pools**, **tasks**, a **dispute workflow**, and an **audit trail**.

It's a backend-heavy project built around problems that don't show up in typical CRUD apps: financial history that has to stay provably correct under concurrent writes, billing cycles that run unattended for months, a notification layer that can't silently lose a delivery, and a family member (a child, an elderly relative) who needs to be represented in the system without ever logging in.

This is a monorepo with two apps:

- **`backend/`** — a Node.js/Express API and background job system (Supabase, Redis, BullMQ).
- **`frontend/`** — a Vite + React + TypeScript single-page app that consumes the API.

Most of this README focuses on the backend, since that's where the core domain logic lives — the [Frontend](#frontend) section near the end covers the client app's stack.

## In Action

![The full JANS workspace dashboard: summary tiles, overdue contributions, an open dispute, member engagement, a pending-confirmations queue, active events with budget progress, a recurring pool's current cycle, personal tasks, recent milestones, and a human-readable activity feed](media/kith-dashboard-full-workspace-overview.png)

*Everything an admin needs to know about their family's shared finances and responsibilities, on one screen, updated live — pulled from the ledger, the task tracker, the dispute system, and the audit log simultaneously.*

---

## Why I Built This

Families share money and responsibility the same way small companies do — recurring contributions, one-off costs, disputes, people who never quite pay on time — but without any of the tooling a company would reach for. Rent gets split in a group chat. A rotating savings pool gets tracked in someone's notes app. A relative who isn't tech-literate gets left out of the system entirely, even though they're still part of the obligation. I built Kith to see what it looks like to give a household the structure a company gets by default: a real ledger instead of "did you send that already?", scheduled automation instead of one person remembering to open a cycle every month, and a dispute workflow instead of an argument in the family group chat.

I used this project to go deep on problems that don't show up in typical CRUD apps: money that has to be provably correct (corrections instead of edits, idempotency keys, a dispute state machine), recurring billing that runs unattended (cycle generation, carry-forward, per-cycle overrides), and a notification layer reliable enough that a failed push or email doesn't just silently vanish (an outbox pattern re-attempts anything stuck). It's also where I made deliberate, documented trade-offs — like accepting a bounded 30-second staleness window on membership checks to avoid two extra DB round-trips on the hottest path in the app — rather than pretending every corner has a perfect answer.

## What Kith Does

**Shared family workspaces.** A workspace is a household — members, roles (admin/member), and a shared history. A person can belong to more than one (their own family, their in-laws') as a distinct membership in each.

**Financial coordination.** Members submit contributions, admins confirm them, proof-of-payment files are verified server-side, and confirmed entries are corrected (never edited) or disputed through a structured workflow — not a group-chat argument.

**Recurring pools.** Monthly rent, a rotating savings pool, an ongoing care fund — cycles generate automatically ahead of time, open and close on schedule, and can carry forward an unpaid balance into the next cycle, with per-cycle admin overrides (pause, skip a member, adjust a target).

![A recurring pool's Cycles tab showing a closed cycle, an open cycle with a live participant paid/pending/overdue breakdown and a balance carried forward from the prior cycle, and an upcoming cycle with zero collected](media/kith-recurring-pool-cycles-carry-forward.png)

*Cycles open and close on their own — an admin steps in only to override, not to remember.*

**Responsibilities.** Tasks sit alongside money with the same participant/permission model — assign, self-report progress, admin-confirm, attach proof, and get flagged automatically when overdue.

**Accountability & notifications.** Every consequential action is written to an immutable audit log and, where relevant, triggers a notification (in-app, push, or email) — so "who changed this?" and "does everyone know?" both have real answers.

**Inclusion for non-users.** Proxy membership lets an admin record contributions and tasks on behalf of a baby, an elderly relative, or anyone who isn't going to install and learn a new app — without excluding them from the system tracking their obligations.

![The workspace's Members list: 9 members with roles, an admin's engagement status, and two members tagged Proxy — "Baby Kayode" and "Grandma Adaeze" — each shown with the specific admin who manages them](media/kith-members-list-proxy-roles.png)

*Not every family member can use an app. Kith lets an admin record contributions on behalf of a baby or an elderly relative who'll never log in — with a named, accountable manager and the same financial rigor as everyone else.*

---

## Engineering Highlights

**Immutable financial history.** Confirmed ledger entries are never edited in place. A correction creates a new, linked entry referencing the original — the original stays exactly as it was recorded, so the full history (original number, and any later correction) is always visible.

![The Ledger tab for a recurring pool showing six entries: member-submitted contributions confirmed by different admins, one converted from a foreign currency (£15.20 → ₦30,000), and one carried-forward entry explicitly attributed to and confirmed by "System" rather than any human](media/kith-ledger-multi-currency-mixed-status.png)

*Every contribution is fully traceable: who paid, in what currency, who confirmed it, and — for entries the system generates itself, like a carried-forward balance — that it wasn't a person who made the call.*

**Idempotent financial writes.** Ledger submissions carry a client-supplied idempotency key, so a network retry after a flaky response can never create a duplicate entry. A separate, independent duplicate-detection heuristic (same amount, same container, 10-minute window) catches the different problem of a person genuinely double-submitting by mistake — two different failure modes, two different defenses.

![A "Possible Duplicate" modal warning that a similar contribution from the same person was recorded 4 minutes earlier, naming the existing entry it's comparing against, explaining the likely cause, and offering an unblocked "Submit anyway" option](media/kith-duplicate-contribution-detection.png)

*A slow connection or an anxious double-tap shouldn't record the same payment twice — but a genuine second contribution shouldn't be blocked either. Kith warns, shows exactly what it's comparing against, and lets the person decide.*

**Atomic state transitions.** Operations with a real race condition if done as sequential writes — dispute raise/resolve, invite acceptance, contributor-target updates, converting an event into a recurring pool — are pushed into single Postgres RPC calls rather than multi-step application code, so there's no window where two related records can disagree.

**Resilient background processing.** Nine Redis-backed BullMQ queues move slow, scheduled, or external work (notifications, cycle generation, reminders, data export, cleanup) off the request path, so a slow push provider or a heavy CSV export never blocks an API response.

**Notification delivery recovery.** If enqueueing a push or email delivery fails, the delivery is marked `failed` rather than silently dropped, and a background sweep every five minutes re-enqueues anything stuck `pending`/`failed` — a transactional-outbox pattern applied to notification delivery specifically so a failed send leaves a trace instead of just vanishing.

**Automated recurring workflows.** Recurring pools generate roughly three months of upcoming cycles ahead of time, open and close them at each workspace's local midnight, apply admin overrides, and optionally carry an unpaid balance forward — with a daily maintenance job as a fallback if the on-demand generation triggered at creation-time silently failed.

**Layered authorization.** Authentication (`requireAuth`, verifying a Supabase JWT), tenancy (`requireMembership`, verifying active workspace membership), and role-based authorization (`requireAdmin`) are three separate, composable middleware checks — with field-level authorization layered underneath (e.g. a member can edit their own display name but not their own role).

### A Financial Workflow Designed for Auditability

![Diagram of the ledger entry lifecycle: submission with idempotency and duplicate checks, admin confirmation, and — once confirmed — the only two paths an entry can take next, a dispute resolved through an atomic RPC or a correction recorded as a new linked row](media/kith-architecture-ledger-lifecycle-diagram.png)

Once a contribution is confirmed, the record itself is never edited again. A dispute or a correction are the only two ways its effective state can subsequently change — and both are atomic at the database level, so the dispute record and the ledger entry's status can never disagree, even under concurrent access. Full reasoning in [ARCHITECTURE.md §21.1](ARCHITECTURE.md#211-recording-and-confirming-a-contribution-ledger-entry).

---

## Architecture

The API follows a layered **routes → controllers → services → Supabase** structure. Controllers are thin HTTP adapters (parse request, call a service, shape the response); all business logic, validation-adjacent rules, and database access live in the service layer. Services accept plain parameter objects rather than Express `req`/`res`, which is what lets the exact same service function run from an HTTP controller or a background worker.

![Full system architecture: the React client, the Express perimeter and auth chain, the application and domain layers, atomic financial operations, the nine-queue async processing pipeline, and every external service (Supabase, Redis, Resend, Firebase, Sentry, Bull Board)](media/kith-architecture-system-overview-diagram.png)

<details>
<summary>Mermaid version (same diagram, GitHub-native rendering)</summary>

```mermaid
flowchart LR
    Client[Client / Frontend] -->|HTTPS| API[Express API]

    subgraph API_Process [API Process]
        MW[Middleware<br/>auth · rate limit · membership] --> CTRL[Controllers]
        CTRL --> SVC[Services]
    end

    SVC --> PG[(Supabase Postgres)]
    SVC --> ST[(Supabase Storage)]
    SVC --> REDIS[(Redis)]
    SVC -->|enqueue| BULLMQ[BullMQ Queues]

    subgraph Workers [Worker Process]
        BULLMQ --> W1[Notification Worker]
        BULLMQ --> W2[Reminder / Cycle / Task-Overdue /<br/>Invite-Cleanup / Engagement Workers]
        BULLMQ --> W3[Data Export Worker]
    end

    SCHED[Scheduler<br/>BullMQ repeatable/cron jobs] --> BULLMQ

    W1 --> FCM[Firebase Cloud Messaging]
    W1 --> RESEND[Resend Email]
    W3 --> RESEND
```

</details>

The API and the workers can run as **separate processes** (`server.js` for the API, `workers/index.js` for workers + scheduler), which allows the two workloads to be scaled independently in a multi-instance deployment, or as **one process** (`start-all.js`) for local development or small single-instance deployments — both paths call the exact same worker-factory functions, so nothing behaves differently based on which mode is running.

Key cross-cutting mechanisms:

- **Membership resolution** (`middleware/workspace.js`) verifies the caller belongs to `:workspaceId` on every workspace-scoped route, attaches `req.member`/`req.workspace`, and is backed by a 30-second Redis cache (`services/membership-cache.service.js`) with explicit invalidation on role/active-status changes — trading a bounded 30s staleness window for removing two DB round trips from the hottest path in the app.
- **Rate limiting** is Redis-backed (shared across instances) and split by identity availability: an IP-keyed baseline limiter runs globally before auth resolves, and a user-keyed limiter runs on workspace-scoped routes after `requireAuth` has populated `req.user`.
- **Notifications** always go through a single `notification.service.js#send()` entry point, which renders a template, writes an in-app row immediately, and enqueues external (push/email) deliveries — with an outbox worker that re-enqueues anything stuck in `pending`/`failed` for more than 5 minutes.
- **Recurring pools** are driven by two cooperating services: `cycle_generation.service.js` (creates upcoming cycles ahead of time, applying any pause/skip/adjust overrides) and `cycle_lifecycle.service.js` (opens/closes cycles on schedule and, if configured, carries forward unpaid balances into the next open cycle).

### Domain Model

```
Workspace (a household)
 ├─ Members (admin | member, may be a "proxy" member managed by an admin)
 ├─ Groups (named subsets of members)
 ├─ Invite links (token-based, expiring)
 └─ Containers
     ├─ type: "event" (one-off) | "recurring" (pool)
     ├─ Participants (per-container opt-in to money/task tracking, targets)
     ├─ Cycles (recurring containers only — generated/opened/closed automatically)
     ├─ Ledger entries (contribution | expense | correction)
     │   └─ Disputes
     ├─ Contributor targets (standing or per-cycle; carries forward unpaid balances)
     ├─ Tasks
     └─ Milestones / timeline entries
```

Supporting cross-cutting entities: **notifications** (+ deliveries), **audit log**, and **contributor targets** (per-participant, optionally per-cycle, money goals).

Full request-lifecycle diagrams, the database schema, and the reasoning behind every atomic RPC are in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Automation & Background Jobs

![Recurring pool lifecycle: on-demand cycle generation at pool creation, the nightly cycle-generation-maintenance job as a fallback, and the hourly cycle-lifecycle job that opens, closes, and carries forward balances between cycles](media/kith-architecture-recurring-pool-lifecycle-diagram.png)

A recurring pool always has roughly three months of upcoming cycles ready to go — generated on-demand the moment the pool is created, with a nightly maintenance job as a safety net that catches and extends the horizon if that first attempt silently failed for infrastructure reasons. Nine BullMQ queues, each with a dedicated worker, handle everything that doesn't need to finish before the HTTP response is sent:

| Job | Queue | Schedule | Purpose |
|---|---|---|---|
| `reminder-scan` | `reminder-queue` | Daily 07:00 UTC | Upcoming-payment, overdue, admin-summary, and cycle-closing-soon reminders |
| `cycle-lifecycle` | `cycle-lifecycle-queue` | Hourly at :01 (each workspace rolls over at its local midnight) | Opens due cycles, closes ended ones, carries forward unpaid balances |
| `task-overdue-check` | `task-overdue-queue` | Daily 06:00 UTC | Flags pending tasks past their due date and notifies assignee + admins |
| `invite-cleanup` | `invite-cleanup-queue` | Daily 02:00 UTC | Deletes expired, unused invite links |
| `engagement-check` | `engagement-check-queue` | Weekly, Sunday 06:00 UTC | Recomputes each member's `last_active_at` from ledger/task activity |
| `cycle-gen-maintenance` | `cycle-generation-queue` | Daily 03:00 UTC | Ensures recurring pools always have cycles generated 3 months ahead |
| `notification-outbox-scan` | `notification-outbox-queue` | Every 5 minutes | Re-enqueues push/email deliveries stuck `pending`/`failed` for 5+ minutes |
| `notification-retention` | `notification-outbox-queue` | Daily 03:30 UTC | Deletes old notifications; off unless `NOTIFICATION_RETENTION_DAYS` is set |

There are eight scheduled jobs and nine queues in total. `data-export-queue` and `notification-queue` are consumed on-demand (triggered by user action) rather than on a schedule. An admin-only **Bull Board** dashboard (`/admin/queues`, IP-allowlisted + Basic Auth, only mounted if credentials are configured) makes every queue's live job count observable — not just described in a README, but running and inspectable.

![The Bull Board dashboard showing all nine BullMQ queues with their live active, waiting, completed, and failed job counts](media/kith-bull-board-nine-queues-live.png)

*Not a diagram of what the background system is supposed to do — a screenshot of it actually running.*

---

## Security Highlights

- Workspace membership lookups return `404` (never `403`) on access failure, to prevent workspace-ID enumeration.
- Public, unauthenticated lookup endpoints (invite preview, public container view) carry a dedicated, tighter Redis-backed rate limit tuned against token-space enumeration.
- Refresh tokens are stored in an `httpOnly`, `secure` (in production), `SameSite=strict` cookie scoped to `/v1/auth/refresh` — never returned in a JSON body.
- Password changes for a logged-in user require re-verifying the current password via a real sign-in attempt before the change is allowed; the separate password-recovery endpoint checks the JWT's `amr` claim for a `recovery` entry rather than accepting any valid access token.
- Google OAuth `redirect_to` is validated against the configured `FRONTEND_URL` origin or an explicit deep-link allowlist, closing an open-redirect vector.
- Uploaded files are re-verified server-side by checking actual byte signatures ("magic bytes") against the declared content type at confirm-time — not just trusted from the client-declared type at upload-URL-issuance time.
- Ledger entry creation supports client-supplied idempotency keys (plus a duplicate-detection time window) to make retried submissions safe.
- Multi-step state changes that must be atomic (dispute raise/resolve, invite acceptance, contributor-target updates, event→recurring conversion) go through single Postgres RPC calls rather than sequential application-level writes.
- Search and member-listing inputs are escaped before being embedded in `ILIKE` patterns, preventing wildcard-injection.
- The last active admin of a workspace cannot be demoted or removed.
- The Bull Board admin queue dashboard is gated behind an IP allowlist (exact match or CIDR) and constant-time-compared Basic Auth credentials, and is only mounted at all if its credentials are configured.
- Helmet is configured with HSTS, deny-framing, and a `no-referrer` policy; CORS is locked to a single configured origin with credentials enabled (no wildcard fallback).

One honest architectural note: because the backend uses Supabase's **service-role** client (which bypasses Row-Level Security) for nearly all operations, RLS is not the enforcement boundary for this app — the middleware chain above is. That's a deliberate trade-off, not an oversight, and it's why the middleware ordering and consistent application described above carries real weight. Full reasoning in [SECURITY.md](SECURITY.md).

---

## Testing & CI

Tests are split into three Jest projects: unit, integration, and rate-limit. **All three run in CI** on every push and pull request to `main` / `develop`, alongside the frontend tests and a Playwright E2E suite, so a green check covers the unit, integration, rate-limit, frontend, and E2E suites.

| Suite | Command | What it covers | CI job |
|---|---|---|---|
| Unit | `npm run test:unit` | Isolated service/utility logic, no external dependencies | Unit Tests |
| Integration | `npm run test:integration` | Everything under `backend/tests/integration/` except the rate-limit file (23 files: `routes/` ×12, `workers/` ×9, `redis/` ×2) against a real Postgres (via PostgREST) and Redis instance | Integration & Rate-Limit Tests |
| Rate limiting | `npm run test:ratelimit` | Redis-backed request throttling (`tests/integration/redis/rate-limiting.test.js`), run with `NODE_ENV=production` so the limiters actually engage | Integration & Rate-Limit Tests |
| E2E (Playwright) | `npx playwright test` (from `frontend/`) | Real signup/login through the actual UI, against a real running backend and a local Supabase-compatible stack (`@supabase/lite`) — no mocks, no seeded-JWT auth bypass | E2E Tests (Playwright) |

```bash
npm test                # runs all three Jest projects
npm run test:unit       # unit tests only — no external services needed
```

Integration and rate-limit tests need a real Postgres, PostgREST and Redis instance, stood up via Docker Compose:

```bash
npm run test:docker:up      # starts Postgres + PostgREST + Redis via docker-compose.test.yml
npm run test:docker:seed    # applies migrations/001_schema.sql to the test DB
npm run test:integration
npm run test:ratelimit
npm run test:docker:down    # tears the containers back down
```

**In CI**, the *Integration & Rate-Limit Tests* job in [`.github/workflows/test.yml`](.github/workflows/test.yml) runs the two suites back to back (integration first, then rate-limit) against:

- a `postgres:16` service container, seeded from `migrations/001_schema.sql`;
- a `redis:7` service container (integration uses Redis DB 1, rate-limit uses DB 2);
- [PostgREST](https://postgrest.org/) on port 3002, since the app talks to Supabase through a PostgREST-compatible client. supabase-js requests `<url>/rest/v1/...`, which bare PostgREST does not serve, so `backend/scripts/local-test-stack/pgrst-proxy.js` listens on port 3001 and strips the `/rest/v1` prefix.

Unit and frontend tests run in separate, lighter jobs with no service containers.

The *E2E Tests (Playwright)* job stands up the full stack by hand (backend, Postgres/Redis, a local Supabase-compatible auth+REST layer, and the Vite dev server) rather than using Playwright's `webServer` option, since that stack isn't something Playwright can launch as a single process — see [`docs/e2e-local-setup.md`](./docs/e2e-local-setup.md) for the equivalent local setup.

### Test database notes

- **Append-only tables and test cleanup.** `ledger_entries` (confirmed rows can't be deleted) and `audit_log` (append-only) are protected by database triggers, so PostgREST can never delete them. `cleanupWorkspace()` in `backend/tests/helpers/dbHelper.js` therefore removes a seeded workspace over a direct Postgres connection, in one transaction with `session_replication_role = 'replica'`. This is test-only: the triggers stay in force for the application and for every other code path. Set `TEST_DATABASE_URL` to point at the test database (default `postgres://postgres:test@localhost:54322/kith_test`, which matches `docker-compose.test.yml`; CI sets it explicitly). Without direct access the helper falls back to PostgREST deletes, logs a warning, and leaves rows behind.
- **Resetting the local test database.** Some worker tests scan tables globally, so a long-lived local test database that has accumulated leftover rows can make them fail. If a worker suite fails locally but passes in CI, recreate the database (`npm run test:docker:down && npm run test:docker:up && npm run test:docker:seed`) and re-run (PostgREST may need a few seconds to pick up the freshly seeded schema). CI always starts from an empty database.
- **Why the rate-limit file is excluded from the `integration` project.** `rate-limiting.test.js` needs `NODE_ENV=production`; under the integration project's `NODE_ENV=test` the limiters are skipped and its assertions fail. The `integration` project therefore ignores it, and the dedicated `rate-limit` project runs it.

---

## Measured, Not Assumed

Four correctness/performance claims below are independently verified against the real service code and a real local Postgres/PostgREST/Redis stack — not mocked, not estimated. Each experiment is a standalone script that exercises the actual production function (`ledger.service.js createEntry()`, the `set_contributor_target_atomic` RPC, the `enforce_ledger_entry_immutability` trigger, the membership cache) directly, with raw timestamped JSON output kept for every run.

| # | Question | Result |
|---|---|---|
| M1 | Does `set_contributor_target_atomic` keep exactly one current target under concurrent re-assignment? | **Invariant holds at every tested concurrency level (5/25/50)** — but most concurrent callers surface a raw Postgres duplicate-key error rather than succeeding gracefully; see [the fix](#race-condition-fix-concurrent-target-re-assignment) below |
| M2 | Do concurrent `createEntry()` calls sharing one idempotency key produce exactly one ledger row? | **9/9 runs, 0 violations** (concurrency 5/15/30) — the losing caller always gets back the winner's row as a clean idempotent replay, never an error |
| M3 | Can a confirmed ledger entry's amount be mutated by a direct SQL connection, bypassing the app entirely? | **No** — the DB-level trigger rejects it with `P0001`; a legitimate status transition on the same row still succeeds |
| M4 | How much latency does the Redis membership cache save vs. the uncached two-query path? | **~14x p50 speedup** (4 runs, 300 sequential calls/run), 2 DB round-trips avoided per cache hit |

Full methodology, baselines, and stated limitations for each: [`backend/scripts/results/EXPERIMENT_RESULTS.md`](backend/scripts/results/EXPERIMENT_RESULTS.md). Raw run output: `backend/scripts/results/{target-race,idempotency,immutability,cache}/`. How to reproduce any of these locally (no Docker required): [`backend/scripts/MEASUREMENT_README.md`](backend/scripts/MEASUREMENT_README.md).

### Race condition fix: concurrent target re-assignment

M1 found a real liveness bug in `set_contributor_target_atomic`: its `SELECT ... FOR UPDATE` locks the existing current-target row, but once the lock holder commits and supersedes that row, a transaction that was blocked on the lock re-checks its `WHERE is_current = true` clause under READ COMMITTED, finds no match, and attempts a fresh `INSERT` that collides with the winner — a raw `duplicate key value violates unique constraint "idx_targets_current_event"` error instead of a clean serialize. At C=50 concurrent requests, only 11 succeeded; the other 39 failed with that error. The underlying data invariant (never more than one current target) never broke, since it's independently enforced by a partial unique index — but most callers shouldn't have to see a hard DB error for a routine re-assignment race.

Fixed in [`migrations/001_schema.sql`](migrations/001_schema.sql) (the full schema; the fix is part of `set_contributor_target_atomic` itself): the function now retries its supersede-then-insert sequence (bounded, up to 5 attempts) on `unique_violation`, re-reading whichever row is current before each retry, so concurrent callers serialize through the lock instead of surfacing the race to the caller.

---

## Backend Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js ≥ 18, Express 4 |
| Database | Supabase (managed Postgres), accessed via `@supabase/supabase-js` |
| Auth | Supabase Auth (email/password + Google OAuth), JWT bearer tokens, httpOnly refresh-token cookie |
| Cache / Queue backing store | Redis (`ioredis`) |
| Background jobs | BullMQ (queues + workers), `rate-limit-redis` for distributed rate limiting |
| File storage | Supabase Storage (signed upload/download URLs) |
| Validation | Zod |
| Push notifications | Firebase Admin SDK (FCM) |
| Transactional email | Resend |
| Logging | Winston |
| Security middleware | Helmet, CORS, `express-rate-limit` |
| Error tracking (optional) | Sentry (`@sentry/node`) |
| Queue monitoring (optional) | Bull Board, IP-allowlisted + Basic Auth |
| CSV generation | `csv-stringify` |
| Testing | Jest |

---

## API

The backend exposes a versioned REST API under `/v1`. Workspace-scoped routes require an active `workspace_members` row and are mounted at `/v1/workspaces/:workspaceId/...`.

Major resource groups:

- **Auth** — signup, login, refresh, Google OAuth, password reset/change, profile, contacts, GDPR data export
- **Public** — unauthenticated invite preview, invite acceptance, public container share view
- **Workspaces** — CRUD, dashboard, settings, search, announcements, audit log (+ CSV export), overdue summary
- **Members, invites, groups** — membership management, engagement stats, bulk participant assignment
- **Containers** — event/recurring-pool CRUD, complete/archive/restore, convert-to-recurring, cycles
- **Participants, ledger, disputes** — targets, contribution CRUD, proof upload/confirm, corrections, dispute lifecycle
- **Tasks** — CRUD, bulk create, reassign, status override, admin confirm, CSV export
- **Timeline, milestones, notifications** — merged activity feed, user-scoped notification inbox

Every response follows a consistent envelope (`{ data, meta? }` for success, `{ error: { code, message, ... } }` for failures), and list endpoints share a common pagination shape and `?sort=field` / `?sort=-field` convention. Full route-by-route detail is in [ARCHITECTURE.md §7](ARCHITECTURE.md#7-api-architecture) and [PRODUCT_OVERVIEW.md](PRODUCT_OVERVIEW.md). The full machine-readable spec is in [`openapi.yaml`](openapi.yaml).

---

## Backend Project Structure

```
backend/src/
├── app.js                 # Express app: middleware, route mounting, error handler
├── server.js               # API-only process entry point
├── start-all.js             # Combined API + workers + scheduler entry point (local/small deploys)
├── config/                  # External service clients (Supabase, Redis, Firebase, Resend)
├── constants/                # Shared enums (audit action names + descriptions)
├── controllers/               # Thin HTTP adapters — parse req, call service, shape response
├── services/                  # Business logic, DB access, orchestration
├── middleware/                # auth, membership resolution, role checks, rate limiting, logging
├── routes/                    # Express routers, one per resource, mounted in app.js/workspace.routes.js
├── validators/                 # Zod request-body schemas
├── utils/                      # Cross-cutting helpers (errors, pagination, sorting, ILIKE escaping, etc.)
├── queues/                     # BullMQ queue registry + cron scheduler
└── workers/                    # BullMQ Worker process wiring (delegates to services/)
```

---

## Getting Started

### Prerequisites

- Node.js ≥ 18
- A Supabase project (Postgres + Auth + Storage)
- A Redis instance

### Installation

Clone the repo, then install the backend and frontend separately — each has its own `package.json`.

```bash
git clone https://github.com/Devpaul-01/Kith
cd Kith

# Backend
cd backend
npm install
cp .env.example .env   # if present — otherwise see Configuration below
cd ..

# Frontend
cd frontend
npm install
cp .env.example .env   # if present — set VITE_API_URL, VITE_SUPABASE_URL, etc.
cd ..
```

### Running the app

All of the following run from inside `backend/`.

```bash
# Everything in one process (API + workers + scheduler) — local dev
npm run dev            # nodemon
npm start               # node

# Or as separate processes (production-style):
node src/server.js          # API only
node src/workers/index.js   # workers + scheduler only
```

To run the frontend alongside it, open a second terminal:

```bash
cd frontend
npm run dev
```

A `GET /health` endpoint reports Postgres and Redis connectivity and is suitable for a load-balancer health check. The database schema is maintained as a single up-to-date file, `migrations/001_schema.sql`, applied directly to the target Supabase project rather than through an incremental migration runner (changes to an existing database ship as numbered files alongside it, run by hand **before** the matching API is deployed, and removed once production has them) — it also defines the atomic Postgres RPC functions the app relies on (e.g. `convert_event_to_recurring_atomic`, `raise_dispute_atomic`, `set_contributor_target_atomic`).

### Scripts

Run from `backend/`:

| Script | Command | Purpose |
|---|---|---|
| `npm start` | `node src/start-all.js` | Run API + workers + scheduler in one process |
| `npm run dev` | `nodemon src/start-all.js` | Same, with autoreload |
| `npm run worker` | `node src/workers/index.js` | Run workers + scheduler only (it registers the cron schedules itself) |
| `npm run scheduler` | `node src/queues/scheduler.js` | Register/refresh cron jobs only — optional, since `npm run worker` already does this |
| `npm test` | `jest` | Run all three test suites |
| `npm run lint` | `eslint src/` | Lint the codebase |

## Configuration

Required at startup (`server.js` exits immediately if any are missing):

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `REDIS_URL`
- `FRONTEND_URL`

`start-all.js` requires only `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `FRONTEND_URL`. If `REDIS_URL` is unset it logs a warning and starts the API **without** workers or the scheduler. `workers/index.js` (`npm run worker`) requires `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `REDIS_URL`.

Optional, feature-gating integrations — the app boots without these, but the corresponding feature is disabled or degraded:

- `SUPABASE_ANON_KEY` — auth endpoints (login/signup)
- `FIREBASE_SERVICE_ACCOUNT` — push notifications
- `RESEND_API_KEY` — email notifications and data-export emails
- `SENTRY_DSN` — error tracking
- `TRUST_PROXY_HOPS` — number of reverse proxies in front of the API (default `1`, `0` if exposed directly); a wrong value lets per-IP rate limits be bypassed
- `NOTIFICATION_RETENTION_DAYS` — deletes notifications older than this many days (30 or more); off when unset
- `BULL_BOARD_USERNAME` / `BULL_BOARD_PASSWORD` — the `/admin/queues` dashboard, unmounted unless both are set

See the [full environment variable reference](ARCHITECTURE.md#25-configuration--environment-variables) in ARCHITECTURE.md for the complete list, including defaults and every feature-gated toggle (`IDEMPOTENCY_ENABLED`, `FILE_VERIFICATION_ENABLED`, `ALLOWED_DEEPLINK_SCHEMES`, `ADMIN_IP_WHITELIST`, and more).

---

## Frontend

The `frontend/` app is a Vite + React 18 + TypeScript single-page app that talks to the API described above.

| Layer | Technology |
|---|---|
| Framework | React 18 (TypeScript), built/served with Vite 5 |
| Routing | React Router v6, nested routes and layouts, lazy-loaded pages via `React.lazy` + `Suspense` |
| Styling | Tailwind CSS 3 (custom theme) + Radix UI primitives, `lucide-react`, `react-hot-toast` |
| State | Zustand (`authStore`, `workspaceStore`, `uiStore`) for client state; TanStack React Query v5 for server state |
| HTTP client | Axios, wrapped in a single instance that injects the bearer token, unwraps the response envelope, and handles 401s with an automatic refresh-and-retry |
| Forms & validation | React Hook Form + Zod, with schemas written to mirror the backend's own validators |

Route access is layered through composed guards (`ProtectedRoute` → `ProfileGuard` → `WorkspaceGuard` → `AdminRoute`) that mirror the backend's own `requireAuth` → `requireMembership` → `requireAdmin` chain conceptually — though the frontend guard is a UX convenience, not a security boundary; the backend middleware remains the actual enforcement point. The frontend consumes the versioned backend API rather than embedding domain logic in the UI; see [ARCHITECTURE.md §24](ARCHITECTURE.md#24-frontend-architecture) for the full stack-level breakdown, including the project structure and boot-sequence details.

### Deploying the frontend (same-origin API)

The refresh-token cookie is `SameSite=Strict`, so a browser only stores it when the API answers from the same site as the app. On Vercel the app therefore calls `/v1/*` on its own origin, and `frontend/vercel.json` proxies those requests to the backend. That rewrite must stay ahead of the SPA catch-all (a test checks the order). In production leave `VITE_API_BASE_URL` unset; set it only for local development, where the API runs on another port. If the backend's address changes, update the rewrite destination in `vercel.json`.

One trade-off: the backend now sees the proxy, not the user, as the client address (Railway replaces `X-Forwarded-For` and `X-Real-IP`), so the per-IP limiters (auth, refresh, public lookups, general) are shared by all users. The per-user limiters are unaffected.

### Installable app (PWA) and web push

The frontend is an installable Progressive Web App with Firebase Cloud Messaging web push.

**Configuration.** Both are optional and degrade gracefully: with the `VITE_FIREBASE_*` variables in `frontend/.env.example` unset, the push toggle explains that push isn't set up and everything else works. The PWA itself needs no configuration. Push needs the Firebase web app config plus the Web Push certificate key (`VITE_FIREBASE_VAPID_KEY`); the backend half is the existing `FIREBASE_SERVICE_ACCOUNT`.

**Hosting.** In production builds both service workers are registered. To try them locally: **`npm run dev:pwa`** serves and registers the app-shell worker on the dev server (hot reload still works; the worker only touches the HTML shell, offline page and public files, never dev modules), and the Firebase push worker is active in plain `npm run dev` too (put the `VITE_FIREBASE_*` values in `frontend/.env.local`). Editing `frontend/src/sw/app-sw.ts` while `dev:pwa` runs produces a real update, so you can test the "new version ready" prompt. Plain `npm run dev` does *not* register the app-shell worker (it would outlive the dev server and linger on `localhost:<port>`), and removes one left behind by an earlier `dev:pwa` session. `npm run build && npm run preview` exercises the real production worker, including the hashed precache list. `frontend/vercel.json` sets the headers that make updates work (`no-cache` on `sw.js` and `firebase-messaging-sw.js`, immutable caching on `/assets/*`) and keeps the SPA rewrite from swallowing missing assets. On another host, replicate those headers and serve `sw.js`, `firebase-messaging-sw.js`, and `manifest.webmanifest` from the site root. HTTPS is required (localhost is exempt).

**Two service workers, two scopes.** `/sw.js` (scope `/`) is the app-shell worker. `/firebase-messaging-sw.js` is registered at the FCM default scope (`/firebase-cloud-messaging-push-scope`), so the two never compete for control of the page. Both are built by `frontend/vite.sw-plugin.ts` from `frontend/src/sw/`.

**What is, and is not, cached.** Kith handles personal financial data, so the app-shell worker is deliberately *not* a data cache. It only ever handles same-origin `GET` requests for the HTML shell, the offline page, and content-hashed `/assets/*`. API calls (cross-origin, `/v1/*`, anything carrying `Authorization`) never touch it, and the shell is stored under one fixed key so invite and public-token URLs are never written to a cache. Opening the app offline shows an offline screen rather than stale financial data, and does not sign you out.

**Updates.** A new deploy installs in the background and the user is asked to reload (no surprise reload mid-form). If an old tab asks for a page whose code a deploy removed, it shows a plain "Kith has been updated" screen instead of a stack trace.

**Push behaviour.** The permission prompt only ever appears when the user taps the switch in *Settings → Notifications* (or Profile). The backend stores **one push token per account**, so enabling push on a device moves notifications to that device (the UI says so). Signing out detaches the device's token, and a token FCM reports as dead is dropped server-side. Opening a notification deep-links to the right page and workspace, and while the app is visible, pushes arrive as an in-app alert. iPhone/iPad only deliver web push to an app installed to the Home Screen (iOS 16.4+); the UI says so.

**Tests.** `npm test` covers the logic (including the service workers against fakes). `npm run test:e2e:pwa` builds a production bundle, serves it, and drives real Chromium through install, offline, update, privacy and push flows with the backend and Google endpoints mocked (it needs no database or Firebase project). The PWA icons and iOS launch images are placeholders generated from the brand colours by `frontend/scripts/generate-pwa-assets.py`; replace the PNGs in `frontend/public/icons` and `frontend/public/splash` with real artwork (same names and sizes).

---

## Trade-offs & Known Limitations

- **No migration runner.** The schema is maintained directly as a single, up-to-date `migrations/001_schema.sql` file (applied directly to the target Supabase project, and used to seed the test database in CI). Changes an existing database needs are also shipped as numbered scripts in `migrations/`, applied by hand and removed once production has them; nothing records which have run.
- **30-second membership cache staleness.** Membership authorization data is cached in Redis for up to 30 seconds (see [Architecture](#architecture)); a role/access change made outside this application entirely could remain visible for up to that window. Any change made *through* the app invalidates the cache immediately.
- **File-signature verification covers a fixed format set.** Only JPEG, PNG, GIF, WEBP, and PDF are recognized; other declared content types are not blocked for lack of a known signature to check against.
- **Idempotency-key uniqueness is workspace-scoped, not global**, and the 10-minute duplicate-detection window is a heuristic, not a guarantee — a legitimate contribution submitted twice, 11 minutes apart with no idempotency key, will create two entries. A conscious choice: false positives on a genuine second contribution would be more harmful than an occasional true duplicate needing manual correction. (Independently verified under concurrency — see [Measured, Not Assumed](#measured-not-assumed).)
- **Concurrency correctness experiments are single-process.** M1/M2 in [Measured, Not Assumed](#measured-not-assumed) fire concurrent requests from one Node process against a local stack — an appropriate scope for DB-transaction-level correctness questions, but not a substitute for a true multi-process/distributed load test.
- **Service-role Postgres access, not RLS, is the enforcement boundary** (see [Security Highlights](#security-highlights)) — correct as long as the service-role key stays server-side and the middleware chain is never bypassed, but there's no independent database-layer backstop today.
- **One push device per account.** `users.push_token` holds a single token, so push goes to the most recently enabled device; there is no multi-device fan-out. Supporting several devices would need a token table and delivery changes in `notification_delivery.service.js`.
- **Money is summed in integer cents in application code** (`backend/src/utils/money.js`), which assumes every currency is stored at two decimal places (the schema's `numeric(15,2)`). A currency with a different minor-unit exponent would need the scale to become per-currency.

Further reading: [ARCHITECTURE.md](ARCHITECTURE.md) for the full system design and every documented trade-off, and [PRODUCT_OVERVIEW.md](PRODUCT_OVERVIEW.md) for the complete feature and product-decision reference.

## License

Copyright (c) 2026 Ogunsola Toluwase Paul. All Rights Reserved. No permission is granted to use, copy, modify or distribute this code without prior written permission. See [LICENSE](LICENSE).
