# Changelog

This changelog summarizes the notable engineering work behind the Kith
backend, organized by category rather than by release, since the project
does not follow a dated release cadence.

> **About migration files named below:** 002–009 have since been folded into
> `migrations/001_schema.sql` and removed. A new database needs only that file.
> For an older database, recover them from git history.

---

## Reminders and overdue tasks use the workspace's date

Payment reminders and the overdue-task check judged due dates by the UTC date.
They now use each workspace's timezone, as cycle open and close already did.
Both jobs still run once a day at the same UTC times.

The pool and event summary uses the same rule: a participant shows as overdue
from the day after the due date, no longer on the due date itself.

Also now on the calendar date rather than the UTC instant:

- "Days until" for events and payment deadlines on the dashboard.
- A member's last contribution and last activity dates.
- Due dates and cycle ranges on the participant screens, which showed the day
  before for anyone west of UTC.

---

## Disputes audit remediation

Fixes the twelve findings of the Disputes feature audit.

- **Older databases:** this needs the changes from
  `migrations/009_disputes_remediation.sql`, now part of `001_schema.sql`.
- Members can open the disputes they raised (from the notification or
  the ledger row); the workspace-wide list stays admin-only.
- Notes are appended atomically, attributed and timestamped; resolved
  disputes are closed to notes and cannot be altered or deleted.
- The resolution outcome is stored, shown and included in the audit
  entry and notification.
- **API changes:** new `GET /disputes/mine`; list items return
  `note_count` instead of `notes`; an unknown `?status=` is now `400`;
  whitespace-only text is rejected.

---

## Currencies

- Workspaces can use 84 currencies, covering many more African, Asian, Latin American, Middle Eastern and European countries.
- Workspace settings now offers the same list as workspace creation.
- QAR, TRY and SEK were offered but rejected by the API; they are accepted now.
- Amounts still have at most 2 decimal places, including dinar and rial currencies that normally use 3.

---

## Settings, activities and sign-in

- Uploads read the file as soon as it is picked, payment and task proofs included.
- An uploaded workspace picture now saves ("Invalid url" before).
- Members can see a limited activity log.
- Google accounts can set a password by email link.
- The unused workspace visibility setting is gone, and tab lists scroll.
- **Deploying:** redeploy backend and frontend. No migration is needed.

---

## Photos, files and header

- Cover photos and outcome files now load: the bucket is private, so they are
  served through short-lived signed links.
- Uploads read the file before sending, retry one dropped connection, and
  resize large milestone and cover photos.
- The header has no profile button, long workspace names truncate, and
  "Install app" is in the sidebar.
- **Deploying:** redeploy both backend and frontend. No migration is needed.

---

## Groups

- A member of one workspace can no longer remove people from another
  workspace's group.
- Removed members no longer appear in groups or get added to events from one,
  and a failed create or add no longer leaves a half-made group or reports
  success.
- Adding an event's participants from a group of more than 1,000 people no
  longer drops everyone past the first 1,000.
- **Deploying:** run `migrations/008_groups_integrity.sql` **before** the new
  code. Without it, creating a group and adding group members fail. It only
  adds two functions and changes no data.

---

## Members

- A member of one workspace can no longer read another workspace's member
  history or contributions, and members can save their own profile again.
- The database now keeps at least one admin who can sign in per workspace, and
  concurrent edits to a member are versioned and recorded in one transaction.
- **Deploying:** run `migrations/006_members_integrity.sql`, then
  `007_members_decisions.sql`, **before** the new code. Both change data; read
  their headers first. Run `007` again once the new code is live, to convert any
  login-less member the old code created in between.

---

## Timeline and milestones

- An empty milestone update can no longer return another workspace's or a
  deleted milestone. Editing a milestone keeps its type. Photos load through
  signed URLs, and simultaneous uploads are all kept.
- The timeline pages through equal dates without loss, keeps archived completed
  events, and shows load errors instead of an empty history.
- **Deploying:** run `migrations/003_append_milestone_photo.sql` before the new
  code, then optionally `004_retire_legacy_completion_milestones.sql` once.

## Profile

- Changing the profile photo works again. The API accepts the caller's own
  storage path, verifies the upload, and returns a signed URL for display.
- Editing a contact updates it (`PATCH /v1/auth/contacts/{id}`) instead of
  adding a second one. One primary contact per type is enforced by a unique
  index and per-user locking. **Existing databases must run
  `migrations/005_profile_contacts.sql`.**
- Contact and profile input is validated; countries are stored as ISO codes;
  profile responses no longer include push tokens or lifecycle columns.

---

## Security

- **The admin Activities page no longer receives raw database ids, IP
  addresses or user agents.** `getAuditLog` selects explicit columns
  instead of `*` and returns readable `details` label/value pairs
  (identifier-shaped keys and UUID values are dropped) in place of raw
  `metadata` JSON. The CSV export is unchanged and remains the full
  forensic record.
- **The dashboard's Recent Activity is limited for non-admin members** to
  a short allowlist of actions (`MEMBER_VISIBLE_ACTIONS`), and no longer
  sends target ids, actor ids or raw metadata to anyone. Admins still see
  every action. New audit actions are admin-only until added to the
  allowlist.
- **Bull Board admin dashboard IP allowlisting uses exact-match or real
  (IPv4-only) CIDR matching** rather than substring matching, so an
  allowlisted `1.2.3.4` cannot inadvertently match an unrelated IP like
  `21.2.3.40`.
- **Bull Board Basic Auth credentials are compared with
  `crypto.timingSafeEqual`**, a constant-time comparison that guards
  against a timing side-channel on the admin password, with an explicit
  length-mismatch guard since `timingSafeEqual` throws rather than
  returning `false` on mismatched buffer lengths.
- **`helmet()` is configured explicitly** (HSTS with `includeSubDomains`,
  deny framing, `no-referrer` policy), deliberately conservative since the
  same process also serves the Bull Board HTML dashboard under the same
  helmet instance.
- **CORS has no wildcard fallback for `FRONTEND_URL`.** Startup validation
  refuses to boot without it, and a wildcard origin combined with
  credentialed requests would be rejected by browsers anyway — removing
  the fallback keeps the failure mode explicit rather than silently
  breaking cookie-based auth.
- **Confirmed ledger entries are immutable at the database level, not
  just in application code.** `ledger.service.js` already refused to edit
  or delete a confirmed/disputed/resolved entry, but that check was
  bypassable by anything using the service-role key directly. A
  `BEFORE UPDATE`/`BEFORE DELETE` trigger on `ledger_entries` now enforces
  the same rule in Postgres: every column is frozen once an entry is
  confirmed, except `status` (only via the whitelisted
  `confirmed → disputed → resolved` transitions) and `proofs`.
- **File uploads (ledger proofs, task proofs, milestone photos) are
  validated against their actual uploaded bytes**, not just the
  client-declared `content_type` and `file_size`. `verifyUploadedFile()`
  checks magic-byte signatures against the declared type at each flow's
  "confirm" step, after the file lands in storage. Configurable via
  `FILE_VERIFICATION_ENABLED`.
- **`/auth/reset-password` only accepts a session established via the
  password-recovery link flow.** It checks the JWT's `amr`
  (Authentication Methods Reference) claim for a `recovery` entry, which
  Supabase includes specifically for that flow.
- **`/auth/change-password` verifies the caller's current password**
  before changing it, via a real sign-in attempt, so a stolen access token
  alone is never sufficient to lock the real account owner out.
- **Google OAuth `redirect_to` is restricted to an allowlist** — only
  honored if it starts with the app's own `FRONTEND_URL` origin or matches
  an explicitly configured mobile deep-link scheme.
- **Signup surfaces partial failure explicitly.** If the Supabase Auth
  user is created but the subsequent `users` table upsert fails, the
  response flags `profile_setup_required: true` rather than hiding the
  failure, prompting the client to call `/auth/register` to repair the
  state.
- **Unauthenticated lookup endpoints (invite preview, public container
  view) have a dedicated `publicLookupLimiter`** (30/min per IP), tuned
  specifically against token-space enumeration rather than relying on the
  general baseline alone.
- **ILIKE search patterns are escaped against wildcard injection.** Raw
  user input containing `%`, `_`, or `\` is escaped before being
  interpolated into a `%...%` pattern, via a shared
  `utils/ilike.js#containsPattern()` applied consistently across workspace
  search and member search.
- **`bank_details` (a sensitive jsonb column) is excluded from the
  `requireMembership` query**, since it has no consumer anywhere in the
  codebase — avoiding fetching a sensitive column into every single
  workspace-scoped request for no benefit.
- **Signup no longer leaks the refresh token in the JSON body.** When
  email confirmation is off, `POST /v1/auth/signup` returned the
  `refresh_token` in the response body and never set the httpOnly cookie.
  It now behaves like login and refresh: the token is delivered only via
  the `refresh_token` cookie and stripped from the body, as the API
  reference already documented.

## Reliability & Correctness

- **Admin announcements were never delivered.** `announceToWorkspace`
  tagged each notification with `reference_type = 'workspace'`, which the
  `notifications_reference_type_check` constraint does not allow. Every
  insert failed, the error was caught and logged per recipient, and the
  endpoint still returned `{ sent_count: N }`. Announcements are now sent
  without a reference (the workspace is already in `workspace_id`). The
  Announcements form also failed validation silently for the default
  "Everyone" audience, and now only clears after a successful send.
- **The post-signup "Resend verification email" button sent a password
  reset email.** It called `forgot-password`. A new
  `POST /auth/resend-verification` re-sends the signup confirmation
  instead, with the same anti-enumeration response and rate limits as
  `forgot-password`.
- **Every signup or login was broken in production.** `auth.service.js`'s
  `login()` and `getMe()` both embedded `workspaces!inner(...)` with no
  explicit foreign key; `workspace_id` is one of several paths PostgREST
  can resolve between `workspace_members` and `workspaces` (a direct FK
  plus indirect many-to-many paths through other tables), so the embed
  was genuinely ambiguous and PostgREST returned `PGRST201` instead of
  data. Every signup/login fetched a session and then immediately called
  `getMe()` to hydrate it, which threw — the frontend's catch silently
  redirected the user to `/login`. Fixed by naming the exact constraint
  (`workspace_members_workspace_id_fkey`), which PostgREST's own error
  response recommends as the disambiguation mechanism. The same root
  cause (an unqualified `*!inner(...)` embed made ambiguous by a junction
  table — `contributor_targets`, `cycle_carry_forwards`, or
  `ledger_entries` — creating an indirect many-to-many path) was then
  individually verified and fixed across invite preview/accept, public
  container pages, cycle closing, dashboard summaries, contribution
  summaries, group-based participant assignment, target setting, and
  closing-soon reminders; several looked safe on paper (a single direct
  FK) but were still ambiguous via an indirect path, so each fix was
  confirmed against the live schema rather than assumed.
- **Rate limiting silently fell back to an in-memory store in every
  environment**, never actually sharing limits via Redis across
  instances despite the code's own design intent. `rate-limit-redis` v4's
  CJS export is `{ RedisStore, default }`, not a bare constructor; the
  existing `const RedisStore = require('rate-limit-redis')` /
  `new RedisStore(...)` threw on every boot, and `buildStore`'s
  try/catch silently swallowed it.
- **Rate limiting is split into a per-IP baseline and a genuinely per-user
  limiter.** `generalLimiter` is IP-keyed and mounted pre-auth as a
  baseline for all traffic; `userGeneralLimiter` is user-keyed and mounted
  after `requireAuth` on authenticated route trees — each correctly scoped
  to where the identity it needs is actually available.
- **Count-query errors on destructive-guard checks fail loud.** The checks
  preventing "disable money tracking with existing ledger entries" and
  "delete a container with confirmed ledger entries" explicitly check for
  a Postgres error on the count query itself and throw rather than
  silently treating a failed query as a zero count.
- **Invite acceptance is a single atomic conditional `UPDATE ... WHERE
  used_at IS NULL`**, so only one of two concurrent requests can ever
  successfully claim the same invite.
- **The GDPR data export worker resolves `workspace_members` rows once, up
  front, and reuses that resolution for both the ledger query and the task
  query** — since `ledger_entries.contributor_id` and
  `container_tasks.assigned_to` both store `workspace_members.id`, a
  single resolution keeps the two queries consistent.
- **Setting a contributor's target amount is one atomic
  `set_contributor_target_atomic` RPC** rather than several sequential,
  non-transactional writes.
- **Dispute raise/resolve, event-to-recurring container conversion, and
  contact list replacement all go through atomic Postgres RPCs**
  (`raise_dispute_atomic`, `resolve_dispute_atomic`,
  `convert_event_to_recurring_atomic`, `replace_user_contacts_atomic`),
  closing the class of partial-failure risk that multiple
  non-transactional writes describing one logical operation would
  otherwise carry.
- **Ledger corrections can only be attached to confirmed entries.**
  Pending or proof-uploaded entries are edited or deleted directly instead,
  keeping the correction path scoped to genuinely immutable financial
  history.
- **A missing referenced ledger entry on dispute lookup returns a clean
  404** via `.maybeSingle()` and an explicit `NotFoundError`, rather than a
  raw Postgrest error.
- **The notification middleware throws `NotFoundError`** if the caller has
  no active workspace membership, rather than silently proceeding with a
  null recipient ID.
- **`data-export-queue` is registered in the BullMQ queue registry**
  (`QUEUE_NAMES`) alongside every other queue the application uses.
- **Cycle-start notifications send each participant their own target
  amount**, resolved individually per recipient rather than reusing a
  single shared amount.
- **`payment_method` rejects unrecognized values instead of silently
  coercing them to `'other'`.** Known synonyms (`"Bank Transfer"`,
  `"Cash"`, etc.) are still normalized; anything outside the known set is
  a validation error.
- **`family_type` and `recurrence_cadence` database constraints match
  their validator enums exactly**, including a full `weekly` cadence
  implementation in the cycle-generation worker so the value is honored
  end to end, not just accepted.
- **Participants cannot have money tracking disabled while they hold
  confirmed ledger entries** — the same protection that exists at the
  container level is enforced at the participant level too.
- **Cycle-lifecycle carry-forward no longer inserts a `ledger_entries` row
  for an outstanding balance.** It previously inserted one with
  `status: 'confirmed'`, which every summary in the app reads as "money
  received" — making an unpaid participant look like they'd already paid
  the carried-forward amount. It now raises the participant's target for
  the next cycle instead (`apply_cycle_carry_forward_atomic`), so the
  existing paid-vs-target comparison naturally shows the debt as owed, not
  paid. This also fixed a latent bug where the insert set
  `recorded_by: null` against a `NOT NULL` column, which would have
  thrown on every run for any container with `carry_forward_unpaid`
  enabled and an outstanding balance.
- **Carry-forward idempotency moved from an application-layer note-text
  match to a DB unique constraint** (`cycle_carry_forwards(container_participant_id, from_cycle_id)`),
  closing the same non-atomic check-then-act race this codebase already
  uses atomic RPCs to avoid elsewhere.
- **A single participant's carry-forward failure no longer reopens the
  whole cycle for retry.** It's caught, logged, and skipped per
  participant — consistent with how per-participant notification
  failures are already handled in the same job.

- **`filter[...]` query parameters now actually filter.** Express's
  default query parser nests `?filter[role]=admin` as
  `req.query.filter.role`, but the member and task list controllers read
  the literal flat key, so `filter[role]`, `filter[is_proxy]`,
  `filter[status]` and `filter[assigned_to]` were silently ignored. A
  small `getFilter()` helper (`utils/queryFilter.js`) reads both shapes.
- **A non-admin targeting a proxy member in `POST .../ledger` now gets
  403**, not a misleading 422 "caller is not a participant". The
  admin-only rule for proxy members was previously never reached for
  non-admin callers.
- **Container creation validation errors use the shared
  `VALIDATION_FAILED` error shape** (via the central error handler)
  instead of an ad-hoc `{ error: { message, issues } }` body.
- **A malformed (non-UUID) `:containerId` returns 404** instead of a 500
  from Postgres rejecting an invalid `uuid` literal.
- **Milestone/container timeline pagination no longer duplicates or
  skips items.** `next_cursor` was derived from the last row *fetched*
  from each source rather than the last item *returned*, and reset a
  source's cursor to `null` once it had nothing on the page, restarting it
  from the top on the next request. Cursors now advance only past
  returned items and keep the incoming cursor for a source with nothing
  on the page.
- **A contribution that was disputed and then resolved in the
  contributor's favor is money actually received, and now counts as
  such everywhere.** Every "money received" filter across the codebase
  (ledger/dashboard/container/participant/invite totals, engagement
  last-activity) checked `status === 'confirmed'` only, so a resolved
  dispute silently vanished from all of them. Worse,
  `cycle_lifecycle.service.js#carryForwardUnpaid` used the same filter,
  so a resolved entry was treated as still unpaid at cycle close and
  re-added as a **new** debt on the next cycle — an actual double-charge.
  Fixed with a single `PAID_STATUSES = ['confirmed', 'resolved']`
  constant (`src/constants/ledger-status.js`), swapped in at every
  "money actually received" call site instead of repeating the ad-hoc
  check that caused the drift. The admin-only non-owner proof-deletion
  guard and the disable-money/remove-participant/hard-delete guards were
  tightened the same way, to treat `resolved` as settled, not just
  `confirmed`.
- **An admin could deactivate (`is_active: false`) the workspace's last
  active admin with no check**, even though the equivalent
  role → `member` demotion was correctly guarded — leaving a workspace
  with zero admins and no path to recover it, since `requireMembership`
  filters on `is_active = true`. `assertNotLastActiveAdmin()` is now the
  single source of truth for "would this leave zero active admins" and
  is wired into both the role-demotion and `is_active` branches of
  `updateMember`, and into `deleteMember`'s guard (previously
  self-removal only).
- **Reassigning `contributor_id` on a pending ledger entry now runs the
  same participant/money-enabled/proxy validation `createEntry` already
  does**, via an extracted `validateContributorForContainer()`.
  Previously `updateEntry` only checked that the new value was a UUID,
  letting an admin reassign a pending entry to an invalid contributor.

- **Decimal money is summed exactly.** Ledger and target amounts are
  `numeric(15,2)` but were summed in JavaScript with `parseFloat` and `+`,
  so `0.70 + 0.10` came out as `0.7999999999999999`. That drift flipped
  real decisions: a member who paid a target in installments could be seen
  as underpaid (about 13% of three-installment cases), triggering phantom
  cycle carry-forwards (rejected by `CHECK (amount > 0)`), "amount
  remaining" reminders, overdue flags, and `partial` instead of `paid`
  statuses, and responses carried values like `4500.599999999999`. All
  summations now use `utils/money.js` (integer cents, converted back once),
  with regression tests that fail on the old code.
- **Dead FCM tokens are dropped instead of retried forever.** A
  `registration-token-not-registered` / `invalid-registration-token` error
  now clears that exact token (scoped to the user so a freshly registered
  one is never wiped), records the delivery as failed, and does not
  re-throw, rather than leaving the token in place and re-failing every
  notification.
- **An invite opened while logged out is resumed after every way of
  signing in.** The invite page saves the token in `localStorage`
  (`pendingInviteToken`) and the page that finishes authentication takes it
  and goes back to `/invite/:token`. This was broken for three of the four
  routes: the email sign-in page redirected to the invite and then fell
  through to the workspace redirects, which replaced it (and the token was
  already cleared); the Google/email-confirmation callback never read it; and
  a `/signup?invite=` token was dropped when email confirmation was required.
  All now share `utils/pendingInvite.ts`, with page-level regression tests.
  Limitation: the token lives in the browser that opened the invite, so a
  confirmation link opened in a different browser or device (common for email
  apps and the installed PWA) cannot resume it. The person is signed in but
  must reopen the invite link, which stays valid until it is used or expires.
- **Sessions survive closing the app.** The refresh-token cookie is
  `SameSite=Strict`, and a browser will not store a cookie like that from an
  API on a different site than the app, so the in-memory session was lost on
  close and the refresh on the next launch had no cookie. It worked in local
  development (`localhost` ports share a site), which hid it. Production now
  calls `/v1/*` on the app's own origin and `frontend/vercel.json` proxies it
  to the backend; `VITE_API_BASE_URL` is left unset there. Trade-off: the
  backend sees the proxy as the client address, so the per-IP rate limiters
  are shared by all users.

## Architecture

- **`workspace.routes.js` is split into one small Router per resource**
  (member, invite, group, container, participant, ledger, dispute, task,
  milestone), each mounted at its original path prefix. This keeps the
  Express static-before-dynamic route-ordering constraint scoped to small,
  individually reviewable files rather than a single very large one.
- **Business logic lives in a dedicated service module per controller.**
  Controllers for auth, container, dashboard, dispute, group, invite,
  ledger, member, milestone, notification, participant, search, task, and
  workspace are thin HTTP adapters; all Supabase/RPC calls, validation-
  adjacent business rules, and orchestration live in
  `services/*.service.js`.
- **The same extraction applies to background workers.**
  `background.workers.js`, `notification.worker.js`, and
  `data_export.worker.js` wire a BullMQ `Worker` to a service function; all
  DB reads/writes, notification orchestration, cycle math, and CSV/email
  building live in dedicated service modules
  (`reminder.service.js`, `cycle_generation.service.js`,
  `cycle_lifecycle.service.js`, `task_overdue.service.js`,
  `invite_cleanup.service.js`, `engagement_check.service.js`,
  `notification_outbox.service.js`, `notification_delivery.service.js`,
  `data_export.service.js`).
- **Audit-log concerns are split into two distinctly-named services** to
  keep responsibilities clear: `audit.service.js` (the fire-and-forget
  `log()`/`fromReq()` writer used by every mutating endpoint) and
  `audit_log.service.js` (the paginated *read* view and CSV export used by
  the admin audit-log UI).
- **Notification concerns are split into two distinctly-named services**
  for the same reason: `notification.service.js` (the central sender every
  controller/worker dispatches through) stays separate from
  `notification_inbox.service.js` (a recipient reading/managing their own
  inbox — list, unread count, mark-as-read).
- **Member-engagement computation is unified into a single shared
  implementation**, `engagement.service.js#fetchEngagementData`, used by
  both the engagement-check worker and the member controller's engagement
  endpoint — a single batched implementation rather than two independent
  ones.
- **Task CSV export is unified into a single shared implementation**,
  `export.service.js#exportTasksCSV`, with an `assignedTo` filter used by
  both the admin export path and the member-scoped path.
- **Pagination and sorting utilities are used consistently by every list
  endpoint** — `utils/pagination.js#getPagination()` and
  `utils/response.js#paginate()` centralize page/per_page/offset math and
  the pagination envelope; `utils/sorting.js#getSort()` centralizes
  `?sort=` parsing (descending-prefix handling, field whitelisting).
- **Timeline pagination uses per-source cursors.** The `/timeline`
  endpoint merges two sources (completed containers and milestones) and
  tracks `before_container` and `before_milestone` independently, so an
  uneven split between the two sources on one page never causes an item to
  be skipped on the next page. A bare `before` param is still honored for
  backward compatibility on the first request.
- **`family_type` is declared once**, shared consistently across the
  create-workspace and update-workspace validation schemas.
- **`last_seen_at` debounce uses a Redis `SET ... NX EX` claim**, giving
  true single-writer-per-window behavior across the whole fleet rather
  than one write per instance, and fails open (skips the write, doesn't
  block auth) if Redis is unavailable.
- **Workspace membership lookups are cached in Redis for 30 seconds**
  (`requireMembership`, which runs on every route mounted under
  `/v1/workspaces/:workspaceId`), with explicit invalidation on any write
  that changes an authorization-relevant field (`role`, `is_active`,
  `is_proxy`, `proxy_managed_by`) or on workspace deletion — an explicit,
  bounded staleness tradeoff.
- **Contact-list replacement is one atomic RPC** rather than a
  delete-then-upsert sequence, closing the window where a failed upsert
  after a successful delete could lose a user's contact methods with no
  rollback.

## Added

- **Full audit coverage for container creation, groups, and direct member
  creation** — `CONTAINER_CREATED` and the full set of `GROUP_*` actions,
  plus `MEMBER_CREATED`, along with the corresponding `audit.log()` call
  sites, so the activity feed captures "who created this savings pool" and
  "who added someone to this group" alongside every other tracked action.
- **`cycle_closing_soon` and `overdue_summary_admin` notifications are
  fully wired end to end**: `cycle_closing_soon` notifies participants of
  open recurring-pool cycles ending within 3 days who still have an
  outstanding balance; `overdue_summary_admin` sends workspace admins a
  per-container daily summary of overdue contributors, reusing data
  already fetched by the overdue-reminder scan rather than an extra query.
- **GDPR data export** (`POST /v1/auth/data-export`) — queues an async
  job that emails the requesting user CSV exports of their ledger
  contributions and task assignments across every workspace they were
  an active member of.
- **Notification outbox scanner** — a scheduled job that finds delivery
  records stuck in `pending` or `failed` (external channels only) for
  more than 5 minutes and re-enqueues them, closing the gap where a
  `queue.add()` failure at send time would otherwise silently drop a
  notification with no retry path (`notification_outbox.service.js`,
  scheduled every 5 minutes via `queues/scheduler.js`).
- **Integration and rate-limit tests run in CI.** Both suites were
  previously disabled; the workflow now has one *Integration &
  Rate-Limit Tests* job (plain `postgres:16`, `redis:7`, PostgREST behind
  a small `/rest/v1`-stripping proxy). The `integration` Jest project
  ignores `rate-limiting.test.js`, which needs `NODE_ENV=production` and
  runs in its own project. See the *Testing & CI* section of the README.
- **Test cleanup can remove append-only data.** `cleanupWorkspace()`
  purges a workspace (including confirmed `ledger_entries`, `audit_log`
  and non-cascading children) over a direct connection with
  `session_replication_role = 'replica'`, test-only, so seeded data no
  longer accumulates and the database triggers stay untouched for the app.
- **Installable PWA with web push.** Manifest, icons, iOS launch images, an
  app-shell service worker, install and update prompts, an offline screen,
  and a working Firebase web push client (previously only a commented-out
  stub). The app-shell worker only handles same-origin `GET` requests for
  static assets and a fixed-key HTML shell; API traffic is never cached.
  Opening the installed app offline no longer signs the user out, and a
  page whose code a deploy removed shows a plain message instead of a stack
  trace. A self-contained browser e2e suite (`npm run test:e2e:pwa`) covers
  install, offline, update, privacy and push flows.
- **`DELETE /auth/push-token`**, called on logout and when push is turned
  off, plus exclusive token registration: a token is released from any other
  account before being assigned, so a shared browser can't deliver one
  user's notifications to the next.
