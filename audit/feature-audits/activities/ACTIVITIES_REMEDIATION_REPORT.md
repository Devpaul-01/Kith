# Activities — Remediation Report

Remediates the audit “FEATURE AUDIT — Activities (workspace audit log viewer and CSV export)”.
Audited commit: `f919409`. Remediation is based on `main` at `01dc9fb`.

## A. Executive summary

- **14 of 14 confirmed findings (ACT-01 … ACT-14) are FIXED.** None partially fixed or blocked.
- One further serious defect was found and fixed (**AF-1**: “Member Joined” never appeared on Activities).
- No database schema or migration change.
- All local suites pass. Hosted Supabase was **not** used (see F).

“Fixed” for ACT-06 means new entries carry their subject. Entries already written cannot be
back-filled, because `audit_log` is append-only.

## B. Original audit findings

| ID | Severity | Title | Final status |
|---|---|---|---|
| ACT-01 | P2 | “To” date filter excludes the whole selected day | FIXED |
| ACT-02 | P2 | CSV export vulnerable to spreadsheet formula injection | FIXED |
| ACT-03 | P2 | Export hides DB errors behind 200; `limit` unvalidated | FIXED |
| ACT-04 | P2 | Export silently drops the oldest entries above 1,000 | FIXED |
| ACT-05 | P2 | Role/privilege changes never appear | FIXED |
| ACT-06 | P2 | Many entries don’t say what/who was acted on | FIXED (new entries) |
| ACT-07 | P2 (P1 if the UI exposed it) | Force-delete returns 200 and logs a removal while the member remains | FIXED |
| ACT-08 | P2 | A page beyond the last returns 500 | FIXED |
| ACT-09 | P2 | Action filter incomplete; icons missing | FIXED |
| ACT-10 | P3 | Removed members cannot be selected as Actor | FIXED |
| ACT-11 | P2 | Changing a filter does not reset the page | FIXED |
| ACT-12 | P2 | Request failures shown as “No activities found” | FIXED |
| ACT-13 | P3 | No indication that filters are active | FIXED |
| ACT-14 | P3 | Export button has no in-flight guard | FIXED |

Concerns and decisions from the audit:

| ID | Outcome |
|---|---|
| SE-1 (browser-local vs UTC day) | Addressed with ACT-01: the page sends local-day instants. Tested in several time zones. |
| SE-2 (no pagination tiebreaker) | `id` added as tiebreaker. **Not reproduced**: its test also passes on the old code. |
| PA-1 (best-effort audit writes) | Product decision, unchanged. |
| PA-2 (actor name is a live join) | Product decision, unchanged. |

## C. Finding-by-finding

Test files are abbreviated:
**IT** `backend/tests/integration/routes/activities.audit-log.test.js` (real Postgres),
**UT** `backend/tests/unit/**`,
**FT** `frontend/src/pages/activities/ActivitiesPage.test.tsx`,
**E2E** `frontend/e2e/activities.spec.ts`.
Verification results for every suite are in E.

### ACT-01 — date range
- **Root cause:** a date-only `to` was compared with `lte`, i.e. midnight at the start of that day.
- **Fix:** date-only `to` means “before the next day”. The page sends the viewer’s local start and end of day (to the microsecond).
- **Files:** `audit_log.service.js`, `workspace.validator.js`, `ActivitiesPage.tsx`, `utils/date.ts`.
- **Tests:** IT, UT, FT, `date.localDay.test.ts`, E2E (UTC, Auckland, Los Angeles). **FIXED.**

### ACT-02 — CSV formula injection
- **Root cause:** cells were quoted but not passed through the existing `csvSafe` helper.
- **Fix:** every cell goes through `csvSafe` before quoting.
- **Files:** `audit_log.service.js`.
- **Tests:** IT (real rename, then export), UT, E2E. **FIXED.**

### ACT-03 — export errors and `limit`
- **Root cause:** the export ignored the query error, and `limit` was passed through unchecked.
- **Fix:** Zod schemas for list and export filters; `limit` is a whole number from 1 to 50,000; every query error is raised.
- **Files:** `workspace.validator.js`, `audit.controller.js`, `audit_log.service.js`, `constants/audit-limits.js`.
- **Tests:** IT, UT. **FIXED.**

### ACT-04 — oldest entries dropped
- **Root cause:** the page asked for `limit=1000`, newest first, with no signal that more existed.
- **Fix:** the server reads in batches of 1,000 with a `(created_at, id)` cursor, up to 50,000 rows. It returns `X-Total-Count`, `X-Exported-Count` and `X-Truncated` (exposed through CORS). The page keeps a warning on screen when the file is incomplete.
- **Note:** my first implementation counted rows before reading. The concurrent-write test showed that entries written during an export could push out the oldest ones with `X-Truncated: false`. It now reads until no rows remain. This was fixed before commit.
- **Files:** `audit_log.service.js`, `audit.controller.js`, `app.js`, `ActivitiesPage.tsx`.
- **Tests:** IT (1,050 rows, tied timestamps across a batch boundary, concurrent writes), UT, FT, E2E (1,200 and 50,010 rows). **FIXED.**

### ACT-05 — privilege changes missing
- **Root cause:** `updateMember` wrote only to `member_profile_audit`.
- **Fix:** new actions `member.role_changed`, `member.deactivated`, `member.reactivated`, written only after a successful, real change. They are admin-only on the dashboard feed.
- **Decision to confirm:** other profile fields (name, proxy, category, notes) stay out of Activities.
- **Files:** `audit-actions.js`, `member.service.js`, `member.controller.js`.
- **Tests:** IT, UT, E2E. **FIXED.**

### ACT-06 — no subject on entries
- **Root cause:** most writers stored only ids, which the page correctly hides.
- **Fix:** writers snapshot container, group, member, contributor and amount into `metadata`. Name lookups are best effort and log a warning on failure. The page shows the target type. Details are ordered for reading, because `jsonb` does not keep key order.
- **Not covered:** workspace-level entries (the workspace is the context) and invite creation (the link names nobody).
- **Files:** `services/audit-subject.js` and the container, ledger, dispute, group, invite, participant and member services; `audit-actions.js`; `ActivitiesPage.tsx`.
- **Tests:** IT (member, container, group, ledger, survives rename, CSV), UT, FT, E2E. Dispute, group-update, participant and cycle-override snapshots have no dedicated end-to-end assertion. **FIXED.**

### ACT-07 — false removal
- **Root cause:** the result of the delete (and of the soft delete) was ignored.
- **Fix:** errors are raised before any audit entry, notification or cache purge. A foreign-key block returns 422 with guidance. Both writes are also scoped by workspace.
- **Decision:** 422 (like the existing ledger-entry guard) rather than silently downgrading to a soft delete.
- **Files:** `member.service.js`.
- **Tests:** IT, UT, E2E. **FIXED.**

### ACT-08 — page past the end
- **Root cause:** PostgREST answers `PGRST103` for an offset past the last row.
- **Fix:** return an empty page with the real total. The page steps back to the last page.
- **Files:** `audit_log.service.js`, `ActivitiesPage.tsx`.
- **Tests:** IT, UT, FT. **FIXED.**

### ACT-09 — action filter
- **Root cause:** a hand-kept list in the page.
- **Fix:** `GET /audit-log/actions` serves all 35 actions; a contract test requires a label and description for each. Every action has an icon.
- **Tests:** IT, UT, FT, E2E. **FIXED.**

### ACT-10 — removed members
- **Root cause:** the filter used the members list, which excludes removed members.
- **Fix:** `GET /audit-log/actors` returns all members including removed ones, marked “(removed)”.
- **Trade-off:** it also lists removed members who never acted.
- **Tests:** IT, UT, FT, E2E. **FIXED.**

### ACT-11 — page not reset
- **Fix:** every filter change and Reset set page 1 in the same update.
- **Tests:** FT (all four filters), E2E. **FIXED.**

### ACT-12 — errors look empty
- **Fix:** error state with Retry; a failed refresh keeps the entries and says they may be out of date.
- **Tests:** FT, E2E. **FIXED.**

### ACT-13 — hidden active filters
- **Fix:** count badge and accessible name on the Filters button.
- **Tests:** FT, E2E. **FIXED.**

### ACT-14 — duplicate exports
- **Fix:** synchronous in-flight guard and loading state; 120 s timeout for large exports.
- **Tests:** FT, E2E. **FIXED.**

## D. Additional findings

| ID | Finding | Status |
|---|---|---|
| AF-1 | `member.accepted` was stored with `workspace_id` and `actor_member_id` **NULL** (the accept-invite route has no workspace context), so joins never appeared. I would rate it P2. | Fixed in `invite.service.js`; IT and E2E. Old rows stay hidden. |
| AF-2 | The app’s 60 s `staleTime` could show an out-of-date log on return to the page. | Fixed (`staleTime: 0`); FT. |
| AF-3 | Filter and page state was not keyed to the workspace. | Hardening only (switching normally leaves the page); FT. |
| AF-4 | `dispute.service.js` (raise) and `ledger.service.js` (proof submission) pass a container **id** as the notification’s `container` name. | **Not fixed** — outside Activities. |

## E. Test results

| Suite | Command | Before | After |
|---|---|---|---|
| Backend unit | `npm run test:unit` | 65 suites, 1,239 passed | 68 suites, 1,338 passed, 0 failed |
| Backend integration (incl. database and concurrency) | `npm run test:integration` | 271 passed | 24 suites, 330 passed, 0 failed |
| Rate limit | `npm run test:ratelimit` | — | 3 passed |
| Frontend | `npm test` | 78 files, 572 passed | 80 files, 607 passed, 0 failed |
| Time zones | `TZ=… npx vitest run src/pages/activities src/utils/date` (UTC, Lagos, New York, Auckland) | — | 54 passed in each |
| Playwright | `npx playwright test` | — | 17 passed (14 new, 3 existing), 0 skipped |
| Backend lint | `npm run lint` | — | clean |
| Frontend lint | — | — | no ESLint config in the frontend |
| Type check / build | `npm run typecheck`, `npm run build` | — | clean |

**Do the new tests catch the defects?** Run against unchanged `main`: 44 of the 58 integration
tests then present failed, as did 21 of the 24 page tests. Some page tests fail there partly
because the new endpoints and accessible names do not exist. Playwright was not run on the old code.

**Existing tests changed:** `audit_log.service.test.js` was rewritten (it asserted the defects,
as the audit’s OBS-2 noted). Two `ledger.service.test.js` assertions now allow the added subject
keys and check for them. New cases were added to the member-service and validator tests.

**Local environment:** Postgres 16, PostgREST 12.0.2, Redis and, for Playwright, GoTrue 2.180.0
behind a small gateway. No Docker. The API ran with `NODE_ENV=test` for Playwright.

## F. Remaining risks and limitations

- **Deploy the backend before (or with) the frontend.** The new filter lists need the new endpoints.
- **CI change:** the E2E job now uses `NODE_ENV: test`. CI uses `@supabase/lite`, which I did not run locally; check the pull request’s checks. The two large-export journeys are skipped there (no `E2E_DATABASE_URL`).
- **Not run:** hosted Supabase, `backend/tests/sql`, load tests, screen-reader or axe checks, browsers other than Chromium.
- **API behaviour changes:** export default rises from 1,000 to 50,000 rows; `limit` allows up to 50,000 (the audit suggested 10,000); invalid filters now return 400; timestamps without a time-zone offset are rejected.
- **History:** older entries have no subject, older role changes were never recorded, and older joins remain hidden.
- Audited writes now make one or two extra name lookups.
- A 50,000-row export is built in memory; its latency against a hosted database is unmeasured.
- A transaction that commits late with an older timestamp during an export could be missed.
- Audit observations OBS-1 (no time of day on cards) and OBS-4 were not addressed.
