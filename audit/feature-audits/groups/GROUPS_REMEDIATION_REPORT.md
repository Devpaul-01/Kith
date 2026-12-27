# Groups feature — remediation report

Date: December 2026. Audit baseline: `f919409`. Work based on `main` at `01dc9fb`
(three later commits, none of which touched the Groups service or screens).
Branch: `fix/groups-audit-remediation`.

## A. Executive summary

All 14 findings are fixed and covered by regression tests in the tested scope.

**Assessment: ready for production with documented limitations (section H).**
Two conditions: apply `migrations/008_groups_integrity.sql` **before** deploying
the API, and note that nothing was tested against hosted Supabase.

**The audit's own tests were not available.** `groups-audit/`,
`e2e-audit-groups/`, `supporting-evidence/` and `test-results/` are on no remote
branch. The tests here were written from the report, under its paths. They reuse
its IDs where the report says what an ID covered, but they are not the originals
and may not assert exactly the same things. If the originals exist locally,
run them against this branch.

## B. Finding-by-finding status

Test files: **I** = `backend/tests/integration/groups-audit/groups.audit.test.js`,
**U** = `backend/tests/unit/groups-audit/groups.audit.test.js`,
**C** = `frontend/src/pages/groups/Groups.audit.test.tsx`,
**E** = `frontend/e2e-audit-groups/groups.e2e.spec.ts`. All listed tests pass.

| ID | Severity | Root cause | Remediation (main files) | Tests | Status |
|---|---|---|---|---|---|
| GRP-01 | P1 (treat as P0) | Removal filtered by group and member only; controller sent no workspace | Workspace ownership proven before delete, 404 otherwise (`group.service.js`, `group.controller.js`) | I: G-INT-01–03, 06–09; U: G-UNIT-30, 41 | Fixed |
| GRP-02 | P2 | Empty update looked up by id only and ignored the error | Lookup scoped to workspace; errors thrown; 404 when absent | I: G-INT-04, 05, 13, 14; U: G-UNIT-31, 32 | Fixed |
| GRP-03 | P2 | Reads did not filter soft-deleted members | List and detail filter on the member's workspace and `deleted_at`; history rows kept; member removal screen refreshes the groups cache | I: G-INT-10–12; U; E: 04 | Fixed |
| GRP-04 | P2 | Separate writes, ignored errors, no size limit | One database function per write; errors surfaced; 500-id limit | I: G-INT-20, 22–25, 34; U: G-UNIT-06, 21, 40 | Fixed |
| GRP-05 | P2 | `isError` never read | Error state with retry; stale list labelled (`GroupsPage.tsx`) | C; E: 08 | Fixed |
| GRP-06 | P3 | No trim or length rule in the form | Shared form schema for create and edit; server message shown (`groupForm.ts`) | C; E: 06 | Fixed |
| GRP-07 | P3 | Fixed plural | Singular/plural (`GroupDetailModal.tsx`) | C (0, 1, 2, 12); E: 05 | Fixed |
| GRP-08 | P3 | Group could vanish between check and insert | Function locks the group row; returns `not_found`, mapped to 404 | I: G-INT-43, 44; E: 11 | Fixed |
| GRP-09 | P3 | Update stored `""` | Blank stored as `NULL` on create and update; create accepts `null` | I: G-INT-32, 33; U | Fixed |
| GRP-10 | P3 | Delete entry had no metadata | Name taken from the deleted row | I: G-INT-50; U: G-UNIT-50 | Fixed |
| GRP-11 | P3 | Logged requested count | Logs inserted row count | I: G-INT-21 | Fixed |
| GRP-12 | P3 | No audit call | One `container.participants_added` entry with source group (`participant.service.js`) | I: G-INT-51; U | Fixed |
| GRP-13 | P3 | Private query key | `KEYS.groups(workspaceId)` | C; E: 09 | Fixed |
| GRP-14 | P3 | Icon-only buttons | `aria-label` naming action and target | C; E: 14 | Fixed |

### Additional changes

- Add-from-group text now points to the **Groups** section (audit section 10).
- Add-from-group no longer shows "No groups available" when loading failed.
- Create and update descriptions now share the same NUL-character rule, with a clear message.
- Add-from-group looks members up in slices of 100. A 500-member group failed
  on the local proxy because every id went into the request URL (G-INT-24).
- Add-from-group now throws on a container lookup error instead of answering "not found".
- One existing unit test asserted the GRP-04 defect ("logged, not thrown"). It
  now asserts that creation fails. Other group unit tests were updated because
  the writes are now database function calls.

## C. Security review

- **Ownership:** get, update, delete, add, remove and add-from-group all scope
  the group to the workspace in the service layer.
- **Roles:** tested for ordinary members, deactivated admins and admins of other
  workspaces (G-INT-09).
- **GRP-01 severity:** it was a cross-tenant destructive bypass. The project
  rated a comparable flaw (EP-01) P0, so deploy this with that urgency.
- **RLS:** on a local database built from `001_schema.sql` with `anon`,
  `authenticated` and `service_role` roles, `groups` and `group_members` have RLS
  enabled with no policies, and `anon`/`authenticated` have no table privileges.
  The new functions are executable by `service_role` only. The API uses the
  service role, which bypasses RLS, so the service checks are the workspace
  boundary. The production database was **not** inspected.
- **Limitation:** no database constraint forces a `group_members` row to match
  its group's workspace. The application paths enforce it; a trigger would add
  defence in depth.

## D. Data integrity

- **Atomicity:** group creation with members, and bulk add, are each one
  transaction. Injected insert failures leave no group, no rows and no audit entry.
- **Counts:** `added_count` and audit counts come from inserted rows.
- **Soft delete:** history rows are preserved and hidden from reads.
- **Concurrency:** tested with a held delete transaction (deterministic) and
  parallel add/delete rounds. Removal is check-then-delete, which is safe because
  a group never changes workspace.
- **Audit writes** remain best-effort, as elsewhere in the app: a failed write is
  logged, not retried.

## E. Product decisions

| Topic | Decision | Needs owner confirmation? |
|---|---|---|
| Duplicate names (incl. by case) | Unchanged: allowed | Yes, if uniqueness is wanted (would need a database index) |
| Members listing groups | Unchanged: `API_REFERENCE.md` documents it | No |
| Unknown member ids | Unchanged: counted in `already_in_group`. Added `invalid_count` | No |
| Empty PATCH | Validated no-op (200); 404 outside the workspace | No |
| Deactivated but not removed members | Still shown in groups, as in the member directory and add-participants | Yes |
| Maximum ids per request | 500 | Yes, if groups are expected to be larger |
| Add-from-group audit | Logged even when nothing new was added (matches add participants); removed members are not reported as skipped | No |

## F. Test results

Before any change (`01dc9fb`):

| Run | Result |
|---|---|
| `npx jest --selectProjects unit` (backend) | 1,239 passed |
| `npx jest --selectProjects integration --runInBand --forceExit` | 271 passed |
| `npm test` (frontend) | 572 passed |
| `npm run lint` (backend), `npm run typecheck` (frontend) | clean |

New tests against the unfixed code, to show they detect the defects:

| Run | Result |
|---|---|
| New integration tests | 22 failed, 15 passed |
| New component tests | 13 failed, 4 passed |

The new unit and browser tests were not run against the unfixed code.

After the changes:

| Run | Result |
|---|---|
| Backend unit | 1,256 passed (66 suites) |
| Backend integration | 308 passed (24 suites) |
| Backend lint | clean |
| Frontend `npm test` | 589 passed (79 files) |
| Frontend typecheck and `npm run build` | clean |
| `npx playwright test -c playwright.groups.config.ts` | 14 passed |
| Existing browser suite (`e2e/`) | 2 passed, **1 failed** |

The failing existing test is `auth-signup.spec.ts` "already-registered email":
its text locator matched two elements. This branch does not change signup. It
was run with a local Chromium override and was not run on the unfixed code.

CI on the pull request (commit `026fbf7`) passed the Unit, Integration &
Rate-Limit, Frontend and E2E jobs. Its E2E job covers `e2e/`, including the test
that failed locally, so that failure appears specific to the local setup. CI does
not run the Groups browser suite.

The frontend has no lint configuration. Environment: PostgreSQL 16, PostgREST
12.0.2, Redis, and for browser tests `@supabase/lite` with `@sparticuz/chromium`.

`@supabase/lite` did not pass a function's custom SQLSTATE through, which showed
up as a 500 in E2E 11. The function now returns `not_found` as data.

## G. Database changes and deployment

- `migrations/008_groups_integrity.sql` (also folded into `001_schema.sql`):
  `create_group_with_members` and `add_group_members_atomic`. No table or data
  changes. Applied twice to a database built from `main`'s schema; definitions
  match a fresh install.
- **Order:** apply 008, then deploy the API, then the frontend. The new API
  cannot create groups or add members without it.
- **Rollback:** redeploy the old API, then drop the two functions.
- Renumbered from 003 at merge time: production has already had migrations 002–007.
  A trial merge with it had no conflicts; the combined code was not tested.

## H. Remaining risks and unverified items

- Hosted Supabase, production RLS and grants.
- Real mobile devices, browsers other than Chromium, screen readers.
- Load and scale. Hosted PostgREST usually caps rows per response, which could
  truncate very large groups. Not tested.
- The group detail dialog shows "Group not found" for any load failure.
- Group cards are clickable `div`s, so opening a group may not work from a keyboard.
- A change made in another session can take up to the cache's stale time to appear.

## I. Readiness

**Ready with documented limitations**, once migration 008 is applied.
