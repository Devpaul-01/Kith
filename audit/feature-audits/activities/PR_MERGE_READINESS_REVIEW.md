# PR #23 merge-readiness review: Activities audit remediation

- **Review date:** 2026-12-26
- **Commit reviewed:** `b4ac864b13424400702332357aaa2789d1d38f07` (base `main`)
- **Fix commit:** `88aa3a0c88a9b8f8689c9a707073ad8ab7f13c2e` on `review/pr-23-fixes`
- **Verdict on the commit reviewed:** **CHANGES REQUIRED**
- **With the fix commit merged into the PR:** SAFE TO MERGE WITH CONDITIONS

## Scope

The PR fixes findings ACT-01 to ACT-14 on the admin Activities (audit log) page: date filtering,
CSV export, audit coverage, pagination, filters and error states. The original audit report was not
supplied, so findings were checked against the PR's `ACTIVITIES_REMEDIATION_REPORT.md`.

## Findings

| Finding | Status at `b4ac864` | Evidence |
|---|---|---|
| ACT-01 date range excludes the end day | Fixed | Integration, E2E in 3 zones |
| ACT-02 CSV formula injection | Fixed | Integration, E2E |
| ACT-03 export errors and `limit` | Fixed | Integration |
| ACT-04 export drops old entries | Fixed | Integration, E2E with 1,200 and 50,000+ rows |
| ACT-05 privilege changes missing | Fixed | Integration, E2E; only one code path changes role/status |
| ACT-06 entries lack their subject | **Partially fixed** | `dispute.resolved` omitted payer and amount; fixed in the fix commit |
| ACT-07 false removal on force delete | Fixed | Integration, E2E |
| ACT-08 page past the end returns 500 | Fixed | Integration |
| ACT-09 action filter incomplete | Fixed | Integration, E2E |
| ACT-10 removed members not selectable | Fixed | Integration, E2E |
| ACT-11 page not reset on filter change | Fixed | E2E |
| ACT-12 errors shown as empty | Fixed | E2E |
| ACT-13 hidden active filters | Fixed | E2E |
| ACT-14 duplicate exports | Fixed | E2E |
| AF-1 joins never shown | Fixed | Integration |
| SE-2 pagination tiebreaker | Added; defect not reproduced | As the remediation report states |

## Issues found by this review

### R-1 (High, merge blocker): cross-workspace names in the audit log

- **Where:** `backend/src/services/group.service.js`, `removeGroupMember`.
- **Cause:** the group was never checked against the workspace. That gap is already on `main`.
  The PR added group and member name lookups after the delete, which turned it into a name
  disclosure across workspaces. Reproduced against a real database.
- **Fix:** scope the group to the workspace and return 404 otherwise. Unit and integration tests added.
- **Note:** `main` still lacks the ownership check until this is merged. Treat it as urgent.

### R-2 (Low): resolved disputes did not say whose payment

Fixed; integration test added.

### R-3 (Low): API docs out of date

`API_REFERENCE.md` and `openapi.yaml` gave the old 10,000-row cap and omitted two endpoints. Fixed.

## Tests

| Check | At `b4ac864` | With the fix |
|---|---|---|
| Backend lint | Pass | Pass |
| Backend unit | 1,338 pass | 1,339 pass |
| Backend integration (real Postgres, PostgREST, Redis) | 330 pass | 332 pass |
| Rate limiting | 3 pass | Not affected by the fix |
| Frontend unit, typecheck, build | 607 pass, pass, pass | Frontend unchanged |
| Frontend lint | Not run | Not run |
| Playwright (real GoTrue, PostgREST, Postgres) | 16 of 17 | 16 of 17; all 14 Activities journeys pass |

- The new integration suite was run against `main`: 45 of 59 tests fail there, so it detects the
  original defects.
- The one browser failure is `auth-signup.spec.ts` ("already-registered email"): its text selector
  matches two elements. The PR does not touch it. CI on the PR was green.
- Activities and date tests pass 54/54 in UTC, Africa/Lagos and America/New_York. In
  Pacific/Auckland, three `daysUntil` tests in `date.test.ts` fail. The function and tests are
  unchanged by the PR: they build "today" from the UTC date, so they fail when the local date
  differs. This is not a merge blocker.

## Security and data review

- Admin-only access and workspace isolation on the four audit-log endpoints are covered by tests.
- Other new name lookups use ids already validated against the workspace (read from the code).
- No migration. Old audit rows are not backfilled, so they stay without names.

## Observations (not blockers)

- A person who joined by invite now has an audit entry as actor, so `DELETE ...?force=true`
  returns 422 and keeps the history. The web app defines a force handler but never calls it.
- The export is built in memory. Its latency at 50,000 rows on hosted infrastructure was not measured.
- E2E sets `NODE_ENV=test` in CI; in `backend/src` this only skips rate limiting.

## Conditions before release

1. Merge the fix commit into the PR branch and let CI pass.
2. Deploy the backend before the frontend.
