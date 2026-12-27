# Kith — Disputes Feature Remediation Report

| | |
|---|---|
| Source audit | `FEATURE_AUDIT_REPORT.md` (Disputes), findings F01–F12 |
| Base commit | `b2f39f3` (`main`; work began on `01dc9fb` and was rebased twice) |
| Branch | `fix/disputes-audit-remediation`: pull request into `main`, then fast-forward |
| Result | 12 of 12 findings **FIXED** and verified locally · 0 partial · 0 blocked |
| **Production action needed** | Apply `migrations/009_disputes_remediation.sql`. Pushes to `main` deploy automatically |

"FIXED" means fixed in this branch and verified on a local stack. Nothing was run against the hosted Supabase project or the live deployment.

## A. Executive summary

A dispute now works for both parties. The person who raised it can open it, reply, and see what was decided. Notes are attributed and cannot overwrite each other. The decision is stored. Amounts, dates and failures are shown truthfully. Resolved disputes cannot be rewritten.

The most important production risks addressed:

- **Silent data loss:** 8 concurrent notes returned 8 successes but kept only some of them.
- **Unrecorded financial decisions:** "payment upheld" and "payment reversed" looked the same afterwards.
- **Misleading screens:** a €100 payment displayed as "€108", and a server error displayed as "No disputes — Everything looks good."
- **Locked-out members:** the raiser was redirected away from their own dispute.

General health: the money-handling core the audit praised (atomic raise and resolve, reversal, tenant isolation) held up again. No authorization vulnerability was found. The product questions A1–A5 are unchanged and still need an owner's decision (section G).

The audit's probe tests and evidence files were not in any branch, so every reproduction here was written from scratch and run against the unfixed code (`01dc9fb`) first.

| Run against unfixed code (first version of each suite) | Failed | Passed |
|---|---|---|
| Validator unit tests | 17 | 10 |
| Dispute integration suites | 55 | 34 |
| Dispute frontend tests | 29 | 8 |
| E2E journeys | 1 (stopped at F08; 7 not run) | 0 |

The passing tests are controls (isolation, role checks, raise atomicity). Some failures are only because an endpoint or column did not exist yet; they are not evidence of a separate defect. A real-stack probe also confirmed F01: a member opening their own dispute landed on `/app/dashboard`.

## B. Original audit findings

| ID | Severity | Description (as reported) | Status |
|---|---|---|---|
| F01 | P2 | Members cannot open their own dispute in the UI (admin-only routes) | FIXED |
| F02 | P2 | Concurrent notes are silently lost (read-modify-write) | FIXED |
| F03 | P2 | Resolution outcome is never recorded or shown | FIXED |
| F04 | P2 | Notes have no author/time; duplicate React keys (API/UI shape drift) | FIXED |
| F05 | P2 | Payment shown with the wrong amount for its currency (`base_amount` + original symbol) | FIXED |
| F06 | P2 | Failed requests render as "No disputes — Everything looks good." / "Not found." | FIXED |
| F07 | P3 | "Filed" and payment dates always show "—" (field-name drift) | FIXED |
| F08 | P3 | Whitespace-only reason / note / resolution note accepted (API + UI) | FIXED |
| F09 | P3 | Notes accepted on resolved disputes; note count unbounded | FIXED |
| F10 | P3 | Urgent notification (incl. email) prints the container's raw UUID | FIXED |
| F11 | P3 | Resolve/raise mutations leave related caches stale (dead invalidation predicate) | FIXED |
| F12 | P3 | `disputes` rows have no DB immutability guard (resolved rows rewritable) | FIXED |

## C. Finding-by-finding remediation

Test file short names: **REM** `dispute.remediation`, **CON** `dispute.concurrency`, **SEC** `dispute.security`, **DB** `dispute.db-integrity` (all under `backend/tests/integration/routes/`); **LIST**, **DETAIL**, **LEDGER**, **ROUTE** (frontend); **E2E n** journey *n* in `frontend/e2e/disputes.spec.ts`. Every test named here passed in the final run.

### F01 · P2 · FIXED — members could not open their own dispute
- **Issue:** the raiser was redirected to the dashboard from the notification link.
- **Root cause:** `/app/disputes/:id` sat under `AdminRoute`, although the API allows the raiser.
- **Fix:** the detail route moved out of `AdminRoute`; the list stays admin-only. Ledger rows show **View dispute** for the viewer's own disputes, backed by a new `GET /disputes/mine`. 403 and 404 have their own messages.
- **Files:** `router/index.tsx`, `ContainerLedgerPage.tsx`, `DisputeDetailPage.tsx`, `dispute.routes.js`, `dispute.controller.js`, `dispute.service.js`.
- **Tests:** ROUTE (3), LEDGER (link shown / not shown), DETAIL (member can add a note, has no Resolve), REM (`/mine`), SEC (bystander 403), E2E 1, 3, 5.
- **Note:** a payer whose entry an *admin* disputed still gets 403 and no link. That is question A1.

### F02 · P2 · FIXED — concurrent notes lost
- **Issue / root cause:** the service read the `notes` array, appended in JavaScript and wrote the whole array back; the last writer won.
- **Fix:** `add_dispute_note_atomic` locks the dispute row and appends in one statement. It also checks participant, open status and cap inside the same lock. The F12 trigger independently refuses any write that edits or drops existing notes.
- **Design choice:** the audit offered a `dispute_notes` table as an alternative. The atomic append fixes F02, F04 and F09 without moving stored data, so I chose it.
- **Files:** `009_disputes_remediation.sql`, `001_schema.sql`, `dispute.service.js`.
- **Tests:** CON (8 parallel notes → 8 stored with distinct ids; note/resolve race; two forced lock orders; last-slot race), DB (append-only, RPC guards).
- **Verification:** removing `FOR UPDATE` from the function makes the forced-order test fail (500 instead of 422).

### F03 · P2 · FIXED — outcome not recorded
- **Root cause:** `outcome` was an RPC argument that was never stored.
- **Fix:** new `disputes.outcome` column, set in the same transaction as the ledger change. The audit entry keeps the readable `outcome` text and other keys that the merged activities work added, plus `ledger_entry_id`, `container_id` and `reversal_entry_id` (the activity feed hides ids). The notification says whether the payment stands or was reversed. Both pages show an outcome chip; the detail page also shows who resolved it and when.
- **Files:** migration and schema, `dispute.service.js`, `notification.service.js`, both dispute pages, `utils/dispute.ts`.
- **Tests:** REM (both outcomes across resolve, detail, list and mine; audit metadata; notification text), CON (conflicting parallel resolves agree with the ledger), DB (outcome required to resolve), LIST, DETAIL, E2E 5.
- **Note:** disputes resolved before this change keep `outcome = null` and show **Outcome not recorded**. It is not guessed or backfilled.

### F04 · P2 · FIXED — notes unattributed
- **Root cause:** the API returned `{author_id, note, added_at}`; the UI read `id`, `member_name`, `created_at`.
- **Fix:** notes now get an `id` when written. Reads add `member_name` (same-workspace members only, otherwise "Former member") and `created_at`; `author_id` and `added_at` are kept. Older notes get a stable derived id without being rewritten. TypeScript types now match the API.
- **Files:** `dispute.service.js`, `types/models.ts`, `DisputeDetailPage.tsx`.
- **Tests:** REM (4, including legacy and foreign authors), DETAIL (author, time, no duplicate-key warning), E2E 1–2.

### F05 · P2 · FIXED — wrong amount for the currency
- **Root cause:** `base_amount` was formatted with `original_currency`.
- **Fix:** both pages show `original_amount` + `original_currency`; the detail page adds "≈ base amount" when the workspace currency differs.
- **Tests:** LIST, DETAIL (two cases), REM (payload fields).
- **Note:** cross-currency display is verified at component and API level, not in the E2E run.

### F06 · P2 · FIXED — failures shown as success or "Not found"
- **Root cause:** neither page checked the query's error state.
- **Fix:** error panel with **Try again**; separate 403 and 404 screens; a failed background refresh is labelled as possibly out of date.
- **Files:** both dispute pages, `components/ui/ErrorState.tsx` (`role="alert"`).
- **Tests:** LIST (500, network, real empty state), DETAIL (500, 403, 404), E2E 4 (list, detail and a failed resolve).

### F07 · P3 · FIXED — dates always "—"
- **Root cause:** the UI read `created_at`; the API sends `raised_at` and `recorded_at`.
- **Fix:** correct fields and corrected types.
- **Tests:** LIST, DETAIL, REM, E2E 1–2.
- **Not done:** the audit's optional idea of validating responses against a shared schema.

### F08 · P3 · FIXED — whitespace-only text accepted
- **Root cause:** length checks without trimming.
- **Fix:** `.trim()` on all three fields in the API and the raise form; trimmed text is stored. The database also refuses a blank reason on creation and a blank resolution note on resolve.
- **Files:** `ledger.validator.js`, `ContainerLedgerPage.tsx`, `DisputeDetailPage.tsx`, migration.
- **Tests:** `dispute.validators.test.js` (27), REM (400 and nothing written), DB, LEDGER, DETAIL, E2E 1.

### F09 · P3 · FIXED — notes on closed disputes, unbounded
- **Fix:** the atomic append refuses notes unless the dispute is open (422) and caps a dispute at 200 notes. The trigger enforces both for direct writes.
- **Tests:** REM (admin and raiser after resolve; 200th accepted, 201st refused), CON (last-slot race), DB, E2E 5–6.

### F10 · P3 · FIXED — container UUID in the notification
- **Root cause:** `containerId` was passed as the `{container}` variable.
- **Fix:** the activities remediation that reached `main` during this work fixed the same line. This branch keeps that implementation and adds the regression test.
- **Tests:** REM (name present, UUID absent, each admin exactly once), E2E 2.
- **Note:** in-app rows were verified; email and push rendering were not.

### F11 · P3 · FIXED — stale data
- **Root cause:** a predicate compared `queryKey[0]` (always `'workspaces'`) with `'ledger'`/`'container'`, so it never matched.
- **Fix:** `utils/invalidateMoney.ts` invalidates explicit keys on raise and resolve: disputes, dashboard, the container subtree, the container list and member contributions. This covers the raise → list case the audit had not executed.
- **Tests:** DETAIL (key calls, and seeded queries really marked stale), LEDGER (raise), E2E 5 (dashboard count clears without reload).

### F12 · P3 · FIXED — resolved disputes rewritable
- **Fix:** triggers on `disputes`: no deletes; who, what and why are immutable; notes are append-only; nothing changes once resolved; resolving requires an outcome, resolver, time and note. Inserts must start open and stay within one workspace.
- **Files:** migration and schema.
- **Tests:** DB (22), `tests/sql/009_disputes_remediation.sql`.
- **Limit:** row triggers do not fire on `TRUNCATE`, the same as the existing ledger and audit-log guards. No API path can issue it.

## D. Additional findings (not in the original audit list)

| ID | Finding | How confirmed | Action |
|---|---|---|---|
| AF-1 | `GET /disputes?page=N` past the last page returned **500** (PostgREST 416) | Probe on unfixed code | Fixed: empty page with the real total. Tests: unit, REM |
| AF-2 | Disputes beyond the newest 20 were unreachable; no status filter (audit §13 observation) | Code | Fixed: All/Open/Resolved filter and paging. Tests: LIST |
| AF-3 | The ledger offered **Remove proof** on disputed/resolved entries, which the server refuses | Code; new test fails under the old rule | Fixed. Tests: LEDGER, SEC |
| AF-4 | The database allowed a dispute on a `pending` entry through the RPC, and a cross-workspace raiser or entry on direct insert (neither reachable through the API) | Direct SQL against the original schema | Hardened |
| AF-5 | If notification sending threw after commit, the API answered **500** for a change that had happened | Forced failure on unfixed code (not seen naturally) | Hardened: logged, request succeeds |

Smaller related changes: an unknown `?status=` is now 400 instead of an empty list; list items return `note_count` instead of every note body; dispute list rows are real links (keyboard accessible); pager buttons have accessible names; the detail page names the event and links to its ledger, where payment proofs are; `PRODUCT_OVERVIEW.md` no longer says pending entries can be disputed.

**Failures already on `main` (not caused by this branch, not edited):**

1. `workspace.routes` integration test "non-admin is rejected with 403" on the audit log. It fails identically on untouched `b2f39f3`.
2. `activities.spec.ts` "only admins get the log" (E2E), for the same reason: `main` now lets members read a limited log and these two tests still expect 403. GitHub's CI for `b2f39f3` itself reports both jobs as failed.
3. `profile-contacts.db.test.js` (PROF-08) sometimes hits a Postgres deadlock. It passed on repeated runs on both schemas.

Dispute entries are not in the member-visible action list; a new security test pins that.

**Seen but not changed:** `ledger.service.js` `confirmProof` rewrites the whole `proofs` array, so two simultaneous uploads to one entry could drop a file. Read from code, not executed.

## E. Architectural and implementation changes

**Database** (`migrations/009_disputes_remediation.sql`, folded into `001_schema.sql`)
- `disputes.outcome` with two check constraints; index `idx_disputes_raised_by`.
- `enforce_dispute_integrity()` with two triggers.
- New `add_dispute_note_atomic`; `resolve_dispute_with_outcome_atomic` rewritten to be self-contained (same signature; checks the resolver is an admin of that workspace; takes the time from the database clock); `raise_dispute_atomic` limited to confirmed entries.
- Execute rights limited to `service_role`.
- `resolve_dispute_atomic` is left in place but can no longer resolve (no outcome). The application does not call it. The note in the old migration 003 says the **hosted** definition differs from the repo's; I could not inspect it.

**Deployment**
- Vercel and Railway deploy every push to `main`; migrations are applied by hand.
- **Temporary fallback:** if `add_dispute_note_atomic` does not exist yet (PostgREST `PGRST202`), notes are written the old way and an error is logged. So the new backend works before 009 is applied: a full raise → note → resolve flow passed against the old schema.
- Until 009 is applied, F02 is not fixed, no outcome is stored (F03), and F09's cap and F12's locks are not enforced by the database.
- **Delete the fallback** (`appendNoteWithoutMigration009` and its two unit tests) once 009 is applied.
- The migration is transactional, can be re-run, and rewrites no rows. Legacy open disputes with a blank reason or more than 200 notes can still be resolved. It also works applied first: `main`'s backend at `b2f39f3` gave the same integration results on the new schema as on its own (590 passed, the one known failure).
- Manual rollback steps are in the migration header.

**Backend:** writes go through RPCs; database errors map to 403/404/409/422; post-commit notification failures are logged; `GET /disputes/mine`.

**API contract changes:** new endpoint; `outcome` and richer notes; list omits `notes`; stricter validation. `openapi.yaml`, `API_REFERENCE.md`, `CHANGELOG.md`, `ARCHITECTURE.md`, `SECURITY.md` and `PRODUCT_OVERVIEW.md` are updated.

**Evidence storage and security:** no storage code changed. Proof access was already limited to admins and the contributor; tests now pin that for disputed entries.

## F. Test results

Stacks used: Postgres 16 + PostgREST 12.0.2 + Redis (as in CI) for integration; `@supabase/lite` with real auth, the real backend, the built frontend and Chromium 153 for E2E. Final run on the branch rebased on `b2f39f3`.

| Command | Branch | `main` at `b2f39f3` |
|---|---|---|
| `npx jest --selectProjects unit --forceExit` | 1630 passed, 80 suites | 1588, 79 |
| `npm run test:integration` | 684 passed, **2 failed**, 4 skipped | 590 passed, 1 failed, 4 skipped |
| `npm run test:ratelimit` | 3 passed | not run |
| `npm test` (frontend) | 822 passed, 97 files | 783, 93 |
| `npx playwright test` | 56 passed, **1 failed**, 3 skipped | CI reports failed |
| `npm run typecheck` / `npm run build` (frontend) | clean | typecheck clean |
| `npm run lint` (backend) | clean | not run |
| `bash backend/scripts/verify-disputes-migration.sh` | passed | — |

The failures are the pre-existing ones in section D (the second integration failure is the intermittent deadlock). Skipped tests are skipped by design on `main`: two need a direct database URL, one needs Supabase Storage. The frontend has no lint script.

| Category (this change only) | Added | Executed | Passed | Failed | Skipped |
|---|---|---|---|---|---|
| Backend unit | 42 | all, in the 1630 | all | 0 | 0 |
| Dispute integration suites | 95 | 108 (incl. 13 existing) | 108 | 0 | 0 |
| — of which database integrity | 22 | 22 | 22 | 0 | 0 |
| — of which concurrency/atomicity | 10 | 10 | 10 | 0 | 0 |
| — of which security | 36 | 36 | 36 | 0 | 0 |
| Frontend | 39 | 39 | 39 | 0 | 0 |
| Playwright E2E | 8 | 8 | 8 | 0 | 0 |
| Migration | 2 SQL files + 1 script | 1 run of the script | passed | 0 | 0 |

Four existing unit tests were rewritten because they asserted the old whole-array `update` and the old notification variables. Their replacements assert the atomic call and the outcome text.

The migration script applies 009 twice over a database holding legacy rows, runs SQL assertions (grants included when Supabase-style roles exist), and confirms the upgraded schema is identical to a fresh install.

## G. Remaining risks and limitations

**Not verified**
- Production data, RLS and hosted function definitions. Nothing here was run against the hosted project.
- Proof upload and viewing end to end: the local stack has no Storage service.
- Email and push delivery or rendering.
- Firefox, Safari, tablets, and a screen-reader accessibility pass.
- Load testing, and injected database or Redis outages beyond the forced failures above.

**Product gaps and decisions still open**
- Nobody is notified when a note is added, so replies are only seen on the next visit.
- A1: a payer whose entry an admin disputes is not notified and cannot view the dispute.
- A2: reversals after cycle close are not added to carry-forward.
- A3: an admin can raise and resolve their own dispute.
- A4: system reversal rows can themselves be disputed. Checked during this work: totals stay consistent.
- A5: an open dispute at cycle close shows provisional debt.

**Scale limit:** the ledger's "View dispute" lookup reads the viewer's newest 100 disputes per workspace.
