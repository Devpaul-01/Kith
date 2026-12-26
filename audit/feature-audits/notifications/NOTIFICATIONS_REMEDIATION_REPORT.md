# Notifications — Remediation Report

Branch: `fix/notifications-remediation` (based on `origin/main` @ `01dc9fb`). Work was verified against a real
Postgres 16 + PostgREST + Redis + BullMQ stack, and a real Chromium driving the built frontend against a real
backend (details and limits in sections C and D). Counts below are what was actually executed.

## A. Executive summary

All nine findings (F-01 … F-09) were investigated against the current code and **all nine were independently
confirmed** by reading the code paths. Eight are fixed. F-07 is fixed as far as the repository's requirements allow:
failed queue jobs now expire, and database retention is implemented but **off until an operator sets a retention
period**, because no retention requirement exists in the repo and none was invented.

Not done / not verifiable here: the real **proof-upload E2E** (needs Supabase Storage, which the local stack lacks;
covered by a database-backed integration test instead), and the repo's rate-limit test project and older audit E2E
specs were not run. Readiness: the notification defects found by the audit are fixed and regression-tested; I would
not call the feature fully production-verified until the proof-upload journey is run against real Storage and the
retention period is decided (see F).

## B. Finding by finding

### F-01 — mark-as-read outside the newest workspace (P2) — confirmed, fixed
- Root cause: `PATCH /:id/read` used `resolveMember`, which with no `workspace_id` falls back to the newest
  membership, so notifications of any other workspace returned 404.
- Fix: authorization comes from the notification itself. `markAsRead({notificationId,userId,workspaceId})` loads the
  caller's **own active, non-deleted** memberships; the notification's `recipient_id` must be one of them. A
  client-supplied `workspace_id` only narrows that set (never trusted alone). Every failure is the same 404 (no id
  probing). Frontend sends the active `workspace_id`; failure shows a toast (kept in the hook so it survives the
  drawer closing).
- Files: `notification.routes.js`, `notification.controller.js`, `notification_inbox.service.js`,
  `useNotifications.ts`, `notification.service.ts` (frontend).
- Tests: unit (inbox service); integration (two-workspace user: older, newest, wrong workspace_id, other user's, same
  workspace other member, foreign workspace, invalid ids, 401); frontend hook tests; E2E Journey 1/2/6.

### F-02 — cache not workspace-scoped (P2) — confirmed, fixed
- Root cause: query keys `['notifications']` / `['notifications','count']` were shared by all workspaces while the
  drawer stays mounted.
- Fix: keys are `['notifications', ws, 'list'|'count']`; queries only run with an active workspace (the old
  behaviour let the server guess "newest"); no `keepPreviousData`. Push arrival invalidates the `['notifications']`
  prefix. Mark-read invalidates the workspace the mutation was made for. Drawer and page gained an error state with
  retry (previously a failed load looked like "all caught up").
- Tests: hook tests (switch A→B→A, fast switching, slow late response, no workspace, failed fetch, loading),
  drawer component tests, E2E (rapid switching, slow response after switch, refresh, two tabs, mobile).

### F-03 — removed members cannot read `member_removed` (P2) — confirmed, fixed (Option A)
- Decision: **push-only, no deep link.** Option B (a membership-free read path) would add a second authorization
  route into the notifications table, and the product has no screen to show it on (the workspace is gone from the
  user's switcher). `member_removed` channels are now `['push']`, and `member.service` sends no
  `reference_type/id` (the old deep link pointed at a member page in a workspace the user can no longer open). The
  push payload still carries `workspace_id`; the push deep-link handler validates membership, so it is ignored.
- A `notifications` row is still written (deliveries FK to it); it is unreachable through every inbox route.
- Tests: integration (removed member gets 404 on list/count/read-all/read-one incl. their own pre-removal and
  removal notifications; their other workspace still works; only a `push` delivery is created, none `in_app`);
  E2E Journey 3 with a real removal.

### F-04 — outbox duplicate delivery (P3) — confirmed, fixed
- Root cause: `queue.add` without `jobId`, unconditional `status='pending'` reset, no scan exclusion.
- Fix (layered; none alone is sufficient): (1) Redis scan lock → one scanner fleet-wide, fail-closed; (2) stable
  `jobId = delivery-<id>` shared by sender and outbox; (3) existing job inspected — live states
  (waiting/active/delayed/prioritized) are left alone, finished jobs (which would make `add` a silent no-op) are
  removed first; (4) row re-read before enqueue, skipping delivered/exhausted rows; (5) `failed→pending` reset is
  conditional on the row still being `failed`; (6) worker takes a per-delivery Redis lock before its idempotency
  check, and late failure/skip writes can no longer overwrite `delivered`.
- Known limit: at-least-once remains inherent if a worker crashes after the provider accepted the message but before
  the DB write; the lock + idempotency check narrow but cannot remove that window. Delivery lock fails open if Redis
  errors (notifications must not stop), relying on the DB check.
- Tests: unit (outbox, delivery); **real BullMQ/Redis/Postgres** (consecutive and 6 concurrent scans → one job; queue
  alone dedupes; active job untouched; delivered between selection and enqueue; already delivered; budget exhausted;
  permanently-failed job cleared and re-queued; lock expiry; same delivery on two workers sent once; retry sends once;
  late failure cannot undo delivered).

### F-05 — malformed duplicate on proof upload (P3) — confirmed, fixed
- Root cause: `confirmProof` sent `contribution_submitted` with an empty amount and the container UUID — the wrong
  event. Now sends a new `proof_uploaded` type (real amount, container name, `dedupKey proof_uploaded:<entryId>`);
  frontend routes it to the ledger like other contribution types.
- Tests: unit; **real-database integration** of `confirmProof` (storage byte-check stubbed); frontend link test; E2E
  for the contribution-submitted side. **The real proof-upload E2E is blocked** (section D).

### F-06 — "weekly digest" setting (P2) — confirmed, fixed by relabelling
- `email_digest_enabled` gates only dispute and announcement emails (the only two types with an email channel).
  Profile label is now "Email notifications — disputes and announcements" with a truthful description and toasts.
  The workspace "Send weekly digest email" checkbox (read by nothing) is removed. Field names and validators are
  unchanged (no API break); `weekly_digest_enabled` is marked deprecated in `openapi.yaml`. No migration.
- Existing tests prove gating (disabled → skipped, legacy row → sent). Not verified: whether a later workspace
  preferences save drops a previously stored `weekly_digest_enabled` key (harmless: it was never read).
- Tests: frontend label/removal tests; E2E Journey 4 (label, toggle, reload, DB value). Email sending itself is not
  exercised in E2E (no mail provider); covered by backend delivery tests.

### F-07 — no retention / failed-job cleanup (P3) — confirmed, partly implemented by design
- Failed BullMQ jobs: `removeOnFail` was `false` (unbounded); now 7 days / 1000 jobs, completed 24h.
- Database: new daily job (03:30 UTC) deletes notifications older than `NOTIFICATION_RETENTION_DAYS`. **Disabled
  unless set to an integer ≥ 30** (so a typo cannot wipe the inbox). Never deletes a notification with a pending
  delivery or a failed one with retries left; deletes cascade to deliveries (existing FK); bounded batches.
- Migration `002_notifications_created_at_index.sql` (index only; rollback line inside). Applied to isolated test
  DBs; not run against any real environment.
- **Decision needed from you**: a retention period (affects what users can scroll back to) — recommended starting
  point is to choose one deliberately; none is baked in.
- Tests: unit; real-database integration (expired removed + cascaded; recent, pending, retriable-failed kept;
  idempotent; disabled deletes nothing).

### F-08 — invalid `is_read` (P3) — confirmed, fixed
- `is_read` accepts `true|false` (case-insensitive); everything else, including empty, `1/0/yes`, repeated and
  bracketed params, is 400. `page`/`per_page` non-numeric or ≤0 → 400 (over-cap `per_page` still clamps).
  `workspace_id` must be a UUID (was a Postgres error). Tests: integration + E2E.

### F-09 — placeholder re-expansion (P3) — confirmed, fixed
- `renderTemplate` substitutes in a single pass over the template; values are never re-scanned. Missing keys stay
  as-is, null renders empty; email HTML escaping untouched. Tests: unit + persisted-row integration.

## C. Test coverage (executed)

| Suite | Result |
|---|---|
| Backend unit | 66 suites / 1,274 tests passed (was 65 / 1,239) |
| Backend integration (repo's full integration project, real Postgres + Redis) | 27 suites / 332 tests passed |
| of which new: route/remediation, outbox concurrency (real BullMQ), retention, confirmProof | 40 + 15 + 3 + 3 |
| Frontend (vitest) | 80 files / 593 tests passed |
| Typecheck (frontend `tsc`), backend ESLint | clean |
| Frontend production build | succeeds |
| Playwright `e2e/notifications.spec.ts` (real browser, real backend/DB/Redis) | 18 passed, 1 blocked |
| Playwright `e2e/auth-signup.spec.ts` (existing) | 2 passed, 1 failed — pre-existing: its locator also matches the "Already have an account?" link (strict-mode violation); the app does show the correct error. Not touched. |

Red/green check: run against the original `origin/main` code, 36 of the new integration tests fail (22 pass as
unchanged-behaviour controls), so they do detect the defects.

The original audit's test files (`*.audit.test.*`, `auditFakeDb.js`) are **not present in the repository** (the audit
never committed them), so they could not be converted; equivalent regression tests were written from scratch.

## D. Infrastructure limitations
- No Docker/Supabase: the integration stack was Postgres 16 + PostgREST v12.0.2 (official release, checksum-verified)
  + Redis; auth is faked by the repo's own test helper. E2E used `@supabase/lite` for auth/DB.
- Playwright's browser CDN is blocked; Chromium from `@sparticuz/chromium` was used via `PLAYWRIGHT_CHROMIUM_PATH`.
- `@supabase/lite` has **no Storage API**: the proof-upload E2E (journey 5, step 2) is marked `test.fixme` — blocked,
  not passed. Session restore in most E2E tests uses the repo's established refresh-stub technique; Journey 1 uses a
  real UI login.
- Journey 4's "verify email delivery" is not an E2E check (no mail provider).
- Not run: the backend `rate-limit` Jest project, `e2e-audit/*`, `e2e-pwa`, `playwright.pwa` configs.
- Observed, out of scope: the app's "No internet connection" banner covers the header (switcher and bell) while
  offline, so a truly offline user cannot reach them; failure was simulated at the notification requests instead.

## E. Product behaviour changes
- Email preference wording: "Email notifications — disputes and announcements"; workspace weekly-digest checkbox gone.
- Removed members get a push only (no in-app item, no deep link).
- New `proof_uploaded` notification ("<name> uploaded proof of payment for <amount> in <event>") replaces the
  malformed second `contribution_submitted`.
- Invalid notification query values now return 400 instead of being guessed.
- Retention: opt-in via `NOTIFICATION_RETENTION_DAYS`; failed queue jobs expire after 7 days.

## F. Remaining risks
1. Retention period undecided; until set, the notifications table still grows.
2. Proof-upload path unverified against real Storage in a browser.
3. At-least-once window on a worker crash between provider send and DB write (inherent).
4. Pushes already queued before deploy have no jobId; the per-delivery lock covers duplicate processing of those.
5. Migration 002 not exercised on a production-like database.

## G. GitHub delivery
Branch `fix/notifications-remediation`; pushed with a normal (non-force) push and a PR opened into `main` — the PR
description lists the final commit hash. Main itself was not pushed to.
