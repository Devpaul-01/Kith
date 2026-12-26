# Members feature: remediation report

## Summary

All 21 confirmed findings are **FIXED**, each with a regression test that was run. None is partial or blocked.

- **P0 (F-01, F-02):** both cross-workspace leaks are closed and tested.
- **P1 (F-03 to F-06):** fixed. F-06 is enforced by a database trigger, tested with concurrent requests.
- **Deploy order:** apply `migrations/006_members_integrity.sql` to the existing database **and then `migrations/007_members_decisions.sql`, **before** deploying this code. `PATCH member` calls a function 006 creates.
- **Not verified:** nothing was run against hosted Supabase. All results are from local stacks.

## Branch and commits

- Branch: `fix/members-audit-remediation`, from `main` at `01dc9fb` (audit baseline: `f919409`).
- The audit fixes end at `e42605d`. The product decisions (A-1 to A-6) were implemented in later commits. The pull request shows the final head.

| Commit | Content |
|---|---|
| `d48c2cc` | F-01, F-02, S-6 |
| `5352a27` | F-06, F-07, F-08, F-09, S-4 |
| `667c2ad` | F-10, F-14, F-15 |
| `d795728` | F-05 |
| `5179e89` | F-04, F-20, F-21, S-3 (API) |
| `881044d` | S-1, S-2, F-16 (counts) |
| `c7f931c` | F-12 (API) |
| `6ca0598` | Screens: F-03, F-04, F-10 to F-13, F-16 to F-20, O-2, O-3 |
| `e42605d` | Browser journeys |

The audit's own tests and evidence (`audit/feature-audits/members/`) are not on any remote branch, so its 116 tests could not be run. The tests below were written from the report.

## Findings

Test files: **API** = `backend/tests/integration/routes/member.audit.test.js` (real app, Postgres, PostgREST, Redis); **Unit** = `backend/tests/unit/**`; **UI** = `MemberForms.test.tsx`, `MemberPages.test.tsx` and neighbouring Vitest files; **E2E n** = journey n in `frontend/e2e/members.spec.ts`.

| ID | Sev | Status | Root cause | Fix | Tests |
|---|---|---|---|---|---|
| F-01 | P0 | FIXED | History queried by member id only | Shared `findMember` requires the member to be in the URL's workspace | API: foreign history 404; every `/:memberId` route 404. E2E 4 |
| F-02 | P0 | FIXED | Ledger and participations not scoped by workspace | Same check; ledger filtered by workspace; `!inner` on containers | API: foreign summary 404, leaks nothing. E2E 5 |
| F-03 | P1 | FIXED | Form sent admin-only fields, which the API rejects even unchanged | Only changed, permitted fields are sent | UI, API self-edit, E2E 2 |
| F-04 | P1 | FIXED | Blank date input sent as `''` | Both forms send `null`; API also accepts `''` | UI, API, E2E 1 |
| F-05 | P1 | FIXED | Accepting an invite inserted a duplicate of the soft-deleted row | The old membership is restored as a plain member | API, invite unit tests, E2E 6 |
| F-06 | P1 | FIXED | Count then write, with no lock | Constraint trigger `trg_members_keep_admin` locks the workspace row | API: concurrent demote/remove/deactivate rounds. E2E 7 |
| F-07 | P2 | FIXED | Delete errors ignored | Error and affected row checked; 409; audit only on success | API (2 tests) |
| F-08 | P2 | FIXED | Login-less proxy counted as admin | Guard counts login-backed admins; proxy admins blocked by CHECK | API, UI |
| F-09 | P2 | FIXED | Version checked outside the write | `update_member_with_history` locks the row | API: 20 concurrent rounds. E2E 8 |
| F-10 | P2 | FIXED | Constraint errors became 500 | Checked up front (422); error handler maps codes; checkbox disabled | API, errorHandler unit, UI |
| F-11 | P2 | FIXED | Screen read a field the peer view omits | Uses `joined_at` | UI, E2E 3 |
| F-12 | P2 | FIXED | Manager looked up in an unloaded list | API returns `proxy_manager`; admin list loads with the page | API, UI |
| F-13 | P2 | FIXED | Calendar date parsed as UTC midnight | Shared `formatDate` (also profile history) | UI, E2E 11 (three zones) |
| F-14 | P3 | FIXED | Update did not exclude removed rows | Same shared lookup | API |
| F-15 | P3 | FIXED | Manager validated only when `is_proxy` | Validated whenever supplied | API, unit |
| F-16 | P3 | FIXED | Interceptor overwrote nested `meta`; counts included removed | `meta` preserved; counts filtered | axios unit, API, UI |
| F-17 | P3 | FIXED | No inactive marker | "Inactive" badge | UI |
| F-18 | P3 | FIXED | Errors rendered as an empty list | Lost access returns to workspace list with a reason; other errors offer retry | UI, guard and select page tests, E2E 9 |
| F-19 | P3 | FIXED | Clickable `div` rows | Rows and report names are links | UI, E2E 10 |
| F-20 | P3 | FIXED | No date bounds | 1900 to today, API and forms | API, validator unit, UI |
| F-21 | P3 | FIXED | Case-sensitive id comparison | Ids lower-cased | API, unit |

## Suspected items

| ID | Outcome | Evidence |
|---|---|---|
| S-1 row cap | FIXED | With `db-max-rows = 1000`, 1,205 payments summed as 1,000 before the fix. Reads are now paged. |
| S-2 stale membership | FIXED (race) | An invalidation "fence" stops a late cache write restoring access. Unit tests. A Redis outage during invalidation can still leave up to 30 s of access. |
| S-3 clearing DOB | FIXED | API and UI tests. |
| S-4 non-atomic history | FIXED | Update and history are one transaction; API test forces the history insert to fail. |
| S-5 currency comparison | NOT REPRODUCED | Every target write goes through `assertWorkspaceCurrency`, and the base currency locks once targets or entries exist. Only hand-edited or legacy rows could differ. No conversion was added. |
| S-6 foreign participations | FIXED | API test with deliberately inconsistent legacy data fails without `!inner`. |

## Product decisions

The owner asked for the best option on each to be chosen and implemented.

| ID | Decision | What changed |
|---|---|---|
| A-1 login-less members | Always a proxy | `POST member` creates a proxy and refuses role `admin`. A login-less member cannot be made admin or stop being a proxy (422). |
| A-2 proxy managers | Required and reassigned | Defaults to the caller. When a manager is demoted, deactivated or removed, the longest-standing admin takes over (database trigger). |
| A-3 removal | Cancel unused invite links | Removing a member who had a login deletes the workspace's unused links. Links are not tied to a person, so all unused ones go. No ban. |
| A-4 audit trail | Add to Activities | New actions `member.role_changed`, `member.deactivated`, `member.reactivated`. |
| A-5 duplicate names | Keep duplicates | No change. |
| A-6 "paid" with no target | Show "No target" | New `no_target` status. |

Not built: linking an invite to an existing login-less record. It is a new feature, so someone added without an account who later accepts an invite still gets a second record.

## Observations

- **O-1** deferred: the list badge needs `engagement_level`, which the list never returns. It renders nothing. Adding it costs extra queries (product choice); otherwise delete the badge.
- **O-2** fixed: dead force-delete code removed.
- **O-3** fixed: only active admins are offered as managers.
- **O-4** investigated by code reading: notification routes require an active membership in the workspace, so a removed member cannot read the in-app "removed" notice there; it appears if they rejoin. Deferred: telling them needs a decision on email or push.

## Migration

_These files were numbered 002 and 003 until the branch was brought up to date with `main`, which had taken those numbers._

`migrations/006_members_integrity.sql` (idempotent, one transaction; also folded into `001_schema.sql`):

- **Data change:** proxy rows with role `admin` become `member`.
- Adds CHECK `workspace_members_proxy_not_admin`, trigger `trg_members_keep_admin` (error `KTH01`) and function `update_member_with_history` (service role only).
- The file header has queries to find workspaces that already have no usable admin, and cross-workspace proxy managers. Run them; the migration does not repair these.

Verified locally: fresh `001` applies; the old schema with dirty data plus `006` applied twice; the two resulting schemas dump identically, including grants.

`migrations/007_members_decisions.sql` (idempotent, one transaction; run after 006; also folded into `001_schema.sql`):

- **Data changes:** login-less members that are not proxies become proxies with role `member`; proxies without a working manager get the longest-standing admin.
- Adds function `release_member_access` and trigger `trg_members_release_access` (manager handover, invite cancellation).

Verified locally: old `001` with dirty data, then `006`, `007`, `006`, `007`, dumps the same schema as a fresh `001`.

## Commands and results

| Command | Result |
|---|---|
| `backend: npx jest --selectProjects unit` | 1272/1272 (65 suites) |
| `backend: npm run test:integration` | 310/310 (24 suites) |
| `backend: npm run test:ratelimit` | 3/3 (run before the decision changes, which do not touch rate limiting) |
| `backend: npx eslint src` | clean |
| `frontend: npx vitest run` | 604/604 (81 files); also in UTC and America/Los_Angeles |
| `frontend: npm run typecheck` | clean |
| `frontend: npm run build` | succeeds |
| `frontend: npx playwright test` | 14/14 (3 signup, 11 covering the 12 journeys) |

The frontend has no lint script. Baseline before changes: unit 1239, integration 271, Vitest 572, all passing.

New tests against the old code: API suite 27 failed, 5 passed (controls); UI tests 29 failed, 13 passed.

Under `TZ=Pacific/Auckland`, 3 `daysUntil` tests in `utils/date.test.ts` fail. They fail the same way on the untouched baseline.

The local E2E database (`@supabase/lite`) is embedded, so E2E 7 is weaker evidence of concurrency than the API tests on real Postgres.

## Existing tests changed

- `member.service.test.js`: mocks updated for the new queries. The test asserting that a failed history insert does not fail the update described defect S-4 and was replaced. A stale version now raises `ConflictError`.
- `member.routes.test.js`: stale version is 409, previously 422.
- Changed because the decisions changed behaviour: the `createMemberSchema` defaults test (no `is_proxy` default); the manager test in `member.audit.test.js` (another admin now takes over); the create, edit and F-07/F-10 form tests in `MemberForms.test.tsx` (role select and proxy checkbox removed).
- Other existing files only gained tests.

## Remaining risks

- Hosted Supabase behaviour is unverified.
- The member list itself is not paginated, so it stops at the API row cap. The engagement reminder worker has the same limit and a long `.in()` filter.
- The reminder worker updates `last_active_at`, which bumps `updated_at` and can cause a false "changed by someone else" (existing behaviour).
- The trigger does not fire when `user_id` changes, so deleting an auth account can still leave a workspace without an admin.
