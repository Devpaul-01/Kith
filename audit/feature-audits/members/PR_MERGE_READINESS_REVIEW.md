# PR merge readiness review

- **PR:** [#20 fix(members): resolve audit findings and add regression coverage](https://github.com/Devpaul-01/Kith/pull/20)
- **Branch:** `fix/members-audit-remediation`
- **Base:** `main` at `320b3c6bb9373f9a575dd966b2cadd95746ee006`
- **Reviewed commit SHA:** `5db007a08ad843b6f126a2c32b19a94d9264625b` (the commit that adds this report changes nothing else)
- **Verdict:** **APPROVED WITH CONDITIONS**

## 1. Summary

The PR fixes the Members audit findings. The review found three medium defects in behaviour and some smaller ones; all are fixed on this branch with tests. `main` was then merged in (two conflicts, `001_schema.sql` and `models.ts`, both kept both sides) and the PR's migrations were renumbered to 006 and 007.

All checks pass on the reviewed commit. The conditions are operational: both migrations change data and must be applied to production by hand, in order, before the code is deployed (section 6).

Scope: the PR's 14 commits (head `f6bc364`) and full diff, the review fixes, and the merge with `main`. No original audit report was available, so findings were checked against their descriptions in `MEMBERS_REMEDIATION_REPORT.md`, the code and the tests. Hosted Supabase, Railway and Vercel were not touched.

## 2. Original findings

| Finding ID | Status | Notes |
|---|---|---|
| F-01 | Fixed | Profile history is scoped to the workspace. |
| F-02 | Fixed | Contribution summary is scoped to the workspace. |
| F-03 | Fixed | Members can save their own profile. See issue 2 for what the response returned. |
| F-04 | Fixed | Blank date of birth is accepted. |
| F-05 | Fixed | A removed member can rejoin. See issue 2. |
| F-06 | Fixed | Database trigger keeps one usable admin. See the account deletion risk in section 6. |
| F-07 | Fixed | Failed deletes are reported. |
| F-08 | Fixed | Login-less proxies cannot be admins. |
| F-09 | Fixed | Version check and write are one transaction. |
| F-10 | Fixed | Constraint errors no longer return 500. |
| F-11 | Fixed | Joined date reads the right field. |
| F-12 | Fixed | Manager name comes from the API. |
| F-13 | Fixed | Calendar dates do not shift by time zone. |
| F-14 | Fixed | Removed members cannot be updated. |
| F-15 | Fixed | Manager is validated whenever supplied. |
| F-16 | Fixed | `meta` is preserved and counts are filtered. |
| F-17 | Fixed | Inactive badge. |
| F-18 | Fixed | Was partial in the PR: two tabs still showed errors as empty data (issue 3). |
| F-19 | Fixed | Rows work from the keyboard. |
| F-20 | Fixed | Date bounds in API and forms. |
| F-21 | Fixed | IDs compared case-insensitively. |
| S-1 | Fixed | Reads are paged past the row cap. |
| S-2 | Fixed | The race is closed. A Redis outage during invalidation can still leave up to 30 s of access. |
| S-3 | Fixed | Date of birth can be cleared. |
| S-4 | Fixed | Update and history are atomic. |
| S-5 | Unverified | Not reproduced by the remediation; no change made. |
| S-6 | Fixed | Foreign participations are excluded. |
| A-1 | Fixed | Login-less members are always proxies. |
| A-2 | Fixed | Manager is required and reassigned. See the race in section 6. |
| A-3 | Fixed | Removal cancels the workspace's unused invite links. |
| A-4 | Fixed | New actions appear in Activities. |
| A-5 | Fixed | Decision was to keep duplicate names; no code change. |
| A-6 | Fixed | "No target" is shown. |
| O-1 | Unresolved | Deferred product choice; the badge renders nothing. |
| O-2 | Fixed | Dead code removed. |
| O-3 | Fixed | Only active admins are offered as managers. |
| O-4 | Unresolved | Deferred: a removed member cannot see the in-app removal notice. |

## 3. Issues found

| # | Severity | File and line | What was wrong | Impact | Fixed |
|---|---|---|---|---|---|
| 1 | Medium | `frontend/src/components/members/CreateMemberModal.tsx:60` | The manager picker could show "Select an admin" while submitting the caller. | The admin was not shown who would manage the new member. | Yes, `46706a9` |
| 2 | Medium | `backend/src/services/invite.service.js:159`, `backend/src/services/member.service.js:281` | `admin_notes` was returned to the member it is about, on rejoining by invite and on saving their own profile. The second path already existed on `main` but became reachable from the UI through F-03. | Private admin notes disclosed. | Yes, `dfe447f` |
| 3 | Medium | `frontend/src/components/members/ProfileHistoryTab.tsx:47`, `ContributionSummaryTab.tsx:44` | A failed request was shown as "no data". | Misleading screens; F-18 only partly fixed. | Yes, `c346280` |
| 4 | Low | `openapi.yaml:3852` | Create member listed a `viewer` role that the API rejects. | Wrong API contract. | Yes, `23a821b` |
| 5 | Medium | `migrations/` | After `main` moved, the PR's 002 and 003 reused numbers already taken. | Ambiguous order for a hand-run migration. | Yes, `5db007a` |
| 6 | Low | `CHANGELOG.md` | No deploy note for two data-changing migrations. | They could be missed. | Yes, `5db007a` |

Outside this PR: with `CI=true` in the review environment, the unit test process does not exit after all tests pass. A clean `main` checkout does the same there, and GitHub CI on `main` completes normally. Not changed.

## 4. Test coverage and results

Results are for the reviewed commit.

| Check | Result |
|---|---|
| Unit (backend) | 1461 passed, 71 suites |
| Unit and component (frontend, Vitest) | 726 passed, 89 files |
| Integration | 497 passed, 31 suites; rate limit 3 passed |
| E2E (Playwright) | 37 passed, 1 skipped (`test.fixme` in `notifications.spec.ts`: no Storage in the local stack) |
| Type check | Passed |
| Lint | Backend passed; the frontend has no lint script |
| Build | Passed |

Tests added by this review:

- Integration: two for `admin_notes` in member responses.
- Frontend: one for the manager picker, three for the failed-request states.
- E2E journeys 13 to 17: default manager, editing a proxy, deactivate and reactivate in Activities, admin removal (manager handover and invite cancellation), "No target".

Schema check: a fresh `001`, the pre-PR schema upgraded with 002 to 007 (006 and 007 run twice), and `main`'s schema plus 006 and 007 dump identically.

On the PR's original head, its new tests failed against the old code (integration 31 of 39, frontend member tests 25 of 28), so they do detect the defects.

The E2E database is `@supabase/lite`, not hosted Supabase.

## 5. Corrections made

- `dfe447f` keep admin notes out of responses to the member they are about
- `46706a9` show the manager that will be saved in the Add Member form
- `c346280` report failed history and contribution requests
- `23a821b` correct the create-member role in `openapi.yaml`
- `6649603` add E2E journeys 13 to 17
- `3ddeb3b` merge `main`
- `5db007a` renumber migrations to 006 and 007, add the changelog note

## 6. Remaining blockers

No code blockers. Conditions before and after merging:

1. **Before**, run the two check queries in the header of `006_members_integrity.sql`. The migrations do not repair workspaces with no usable admin or managers from another workspace.
2. **Before**, know what `007` changes: login-less non-proxies become proxies with role `member`. Login-less admins lose the role, and these people drop out of engagement reports.
3. **Before merging** (merging is likely to deploy), apply `006` then `007` to production.
4. **After** the new backend is live, run `007` again. The old code can create login-less non-proxies in between. In that window it also returns 500 if asked to create a proxy admin.
5. Merge with "Create a merge commit". "Rebase and merge" will not handle the merge commit on this branch cleanly.

Residual risks, accepted unless you decide otherwise:

- Creating a proxy while its chosen manager is being demoted could leave a non-admin manager.
- Deleting an auth account does not fire the admin guard, so it can leave a workspace without a usable admin.

Other open PRs: #23 edits several of the same member files and will need conflict resolution after this merges. #19 and #16 also edit `001_schema.sql`.

## 7. Final verdict

**APPROVED WITH CONDITIONS**
