# Events & Pools — Remediation Report

Audited commit: `01ae5e3` · Work: 28 local commits on `main` (see §9) · Tracker: `REMEDIATION_PROGRESS.md`

## 1. Verdict

All 3 P0 and all 9 P1 findings are fixed, each with a regression test that was shown to fail without the fix
(unit negative controls, or SQL negative controls with the trigger/index disabled).

**Not claimed as production-ready on evidence from this environment alone.** The auditor's integration suites and
Playwright E2E could not be run here (§7), and migrations 005–009 have only run against a local PostgreSQL 16 scratch
database, never against Supabase. Section 8 lists what must be verified before release. No P0/P1 is *known* to be open.

## 2. Corrections to the audit report

- Table names: the report's `pool_cycles` / `pool_cycle_targets` are `container_cycles` / `contributor_targets`
  (+ `pool_cycle_overrides`, `cycle_carry_forwards`). Line numbers in the report are stale.
- The auditor's tests and evidence files are not in the repository; findings were re-verified by reading the code and by reproducing at unit or real-PostgreSQL level.
- E2E-11 (member view lacks cover photo/outcome) was classed by the audit itself as an ambiguity, not a defect; unchanged.

## 3. Per-finding detail

Severity, root cause, test and commit for every finding are in `REMEDIATION_PROGRESS.md`; the substantive changes:

**P0 — tenancy (EP-01, 01b, 02, 03)** — `9b1176d`, `d33bec9`. The backend uses the Supabase service-role key (RLS bypassed), so
isolation is enforced in code plus, new, in the database: migration `005` adds triggers so a `container_participants` row or an
override can never reference a member of another workspace, even through a future bug. Tests: Jest + `tests/sql/005_workspace_isolation.sql`.

**P1 — stored XSS (EP-24 / E2E-06)** — `b300d02`, `507dedb`. The server no longer trusts a client-supplied URL: it accepts a storage
path under `workspaces/{ws}/outcome/{container}/<name>` (verified to exist) and rebuilds the URL itself. The frontend additionally
refuses to open or embed anything that is not an https URL.

**P1 — money on closed containers (EP-11, EP-12)** — `af2192d`. Migration `006` adds a `BEFORE INSERT` trigger on `ledger_entries`
(contribution/expense only; corrections and reversals still allowed) raising SQLSTATE `KT409` when the container is missing, deleted, not active or has money disabled.
`confirmEntry` refuses deleted containers; `removeParticipant` refuses while paid, pending or disputed entries exist.

**P1 — lifecycle job (EP-10)** — `c8dd0d8`. Open/close/target-generation only touch active, non-deleted pools.

**P1 — pool money core (EP-05, 06, 07, 09)** — `c44c335`, migration `007`. Overrides and standing-target changes now change the real per-cycle target inside one transaction
(`apply_cycle_override_atomic`, `set_contributor_target_atomic` → `resync_upcoming_cycle_targets`). Target rows are superseded, never edited, so history is kept.
A trigger on `ledger_entries` releases carried-forward debt exactly once when a late payment is confirmed (`cycle_carry_forwards.released_amount`; the original `amount` is preserved).
Tests: `tests/sql/007_pool_cycle_targets.sql` (EP-05/06/07/09 scenarios; with the trigger disabled the EP-09 assertions fail).

**P1 — summary maths (EP-08/08b)** — `9ba8c7c`. See progress tracker; events keep their calculation.

**P2/P3** — see the tracker. Notable: EP-15 (migration `008`), EP-17 (completion no longer creates a duplicate milestone), EP-21 (shared validators + error-handler backstop), EP-22/23 (cycle cap and month anchoring).

## 4. Product decisions made (please confirm)

| # | Decision taken | Alternative |
|---|---|---|
| D1 | Money cannot be added to a **completed/archived/deleted** event, including back-dated admin entries. Already-submitted entries on completed/archived events can still be confirmed or rejected (deleted: confirm blocked). | Allow back-dated admin entries on completed events |
| D2 | A new **standing target** updates **upcoming** cycles only. The open cycle and closed cycles keep the billed amount; an admin changes the open cycle with "Adjust target". | Also update the open cycle |
| D3 | `public_show_names` default is now **false for new containers**. Existing rows untouched. | Keep `true` and change the docs |
| D4 | **Archived is read-only** (edit → 422). No "unarchive" was added; completed containers stay editable (outcome notes/photos). | Add unarchive; lock completed too |
| D5 | Far-past `recurrence_start` is **not rejected**; generation is capped at 520 cycles per run and continues next run. Past cycles are closed by the lifecycle job, which also sends notifications. | Reject starts older than N years |
| D6 | **EP-04 not changed.** Docs say members can see their own cycle targets/history; every participant route is admin-only. Authorization was not loosened to satisfy the docs. | Add member self-access routes, or correct the docs |
| D7 | Completion no longer writes a "<name> completed" milestone (Timeline lists the container). | Keep the milestone and hide the container row |
| D8 | A skip override is refused (409) if the member already has non-reversed entries in the cycle or carried-in debt. | Allow and cancel entries |

## 5. SE-1 … SE-5 classification

| ID | Class | Notes |
|---|---|---|
| SE-1 db-max-rows truncation | **Fixed for the four sum-feeding reads**; hosted `db-max-rows` still **needs prod infra** to confirm. Other list endpoints use explicit pagination and were not exhaustively audited. |
| SE-2 public URL vs private bucket | **Needs prod infra** (bucket visibility). Behaviour unchanged. |
| SE-3 cron gap | **Fixed** for add-participant (EP-13); cron timing **needs prod infra** to confirm. |
| SE-4 CSP | **Confirmed, not fully fixed.** Added nosniff / referrer / frame-deny headers only; a CSP needs trial against real Firebase/Supabase origins. |
| SE-5 pending entries vs deletes | Remove-participant **fixed**; container soft-delete deliberately unchanged (restorable). **Confirmed-not-fixed** for delete: pending entries become unconfirmable until restore. |

## 6. API contract changes

- `POST …/containers/:id/complete`: `outcome_files[]` accepts optional `path`; stored entries gain `path`; `url` is rebuilt server-side. Invalid files → 400.
- `PATCH …/containers/:id`: `cover_photos[].path` required; archived container → **422**.
- New `DELETE …/containers/:id/public-link` (admin).
- Public page: `budget_currency` always present (falls back to workspace currency); archived → 404.
- `POST …/cycles/:cycleId/override`: `adjust_target` requires `member_id`; `skip_member` may return **409**; unknown member → 404.
- `GET …/containers/:id/cycles`: open cycles pinned first on page 1.
- Summary for recurring pools: `total_expected_base`, `outstanding_base`, `status`, `progress_pct` are cycle-aware.
- Validation tightened (EP-21): money 0.01–999,999,999,999.99 with ≤2 decimals, dates 1900–2200, `recurrence_days` ≤366, `recurrence_end ≥ recurrence_start`, names trimmed. Data errors from the database now return 400.
- `POST …/convert`: second call → **409**.

## 7. Tests that could not be run

- **Backend integration suites and Playwright E2E**: they need PostgREST and the local Supabase stack. The download of the PostgREST binary was refused by the sandbox, and no alternative route was attempted. These are the auditor's repro tests; please run them on your side.
- Backend `rate-limit` Jest project: not run.
- Real concurrency for EP-14 (parallel requests) is covered by the conditional-UPDATE contract only.
- Migrations were never applied to Supabase; only PostgreSQL 16 locally.

## 8. Migration / deploy requirements and production-only verification

1. Apply `005`–`009` in order (each is idempotent and was applied twice locally, and all nine from scratch on an empty database).
2. **Before 005**: check for existing cross-workspace participant/override rows (the migration emits a WARNING and does not delete them).
3. **008**: if duplicate live conversions exist, the unique index is skipped with a WARNING; soft-delete the extras and re-run.
4. **009 / D3**: list containers that already have a public link and show names, then decide whether to reset them:
   `select id, name from containers where public_token is not null and public_show_names and deleted_at is null;`
   (Because EP-18 is fixed, those pages will now actually list contributor names.)
5. Deploy backend and frontend together (new `path` field, revoke endpoint, `budget_currency`).
6. Production checks: PostgREST embed `workspace_members!container_participants_workspace_member_id_fkey` on the hosted project; storage bucket visibility (SE-2); `db-max-rows`; a CSP trial (SE-4); lifecycle/generation cron timing.

## 9. Commits (oldest first, all authored by Devpaul-01, no trailers)

See `git log 01ae5e3..HEAD`; hashes are in `REMEDIATION_PROGRESS.md`.

## 10. Verification results

| Check | Command | Result |
|---|---|---|
| Backend unit | `cd backend && npx jest --selectProjects unit` | 59 suites, **1162 tests passed** (baseline 58 / 1057) |
| Backend lint | `npm run lint` | clean |
| SQL (real PG 16) | `psql -v ON_ERROR_STOP=1 -d <db> -f backend/tests/sql/00{5,6,7,8}_*.sql` | all pass, on the scratch DB and on a fresh DB built from migrations 001–009 |
| Frontend unit | `cd frontend && npx vitest run` | 66 files, **493 tests passed** (baseline 460) |
| Typecheck | `npx tsc --noEmit` | exit 0 |
| Frontend build | `npm run build` | success |
| Integration / Playwright | — | **not run** (§7) |
