# Timeline and Milestones: remediation report

## 1. Executive summary

All 20 confirmed findings are fixed and covered by regression tests. One part of the work cannot be closed from the repository: **whether the live storage bucket is private is unverified (SE-1)**, and there is a code-level reason to think it may be public. Check that before relying on milestone photo privacy.

Before deploying: run `migrations/002_append_milestone_photo.sql` on the existing database **first**; photo confirmation fails without it.

## 2. Starting point

- Base: `main` at `01dc9fb` (the audit examined `f919409`; each finding was addressed against current code).
- Branch: `fix/timeline-audit-remediation`.
- The audit's own test files and stubs were not in the repository or supplied with the report, so equivalent tests were written from the report.

## 3–6. Findings

| ID | Sev | Status | Root cause | Fix | Regression tests |
|---|---|---|---|---|---|
| TL-01 | P1 | FIXED | Empty-update branch queried by id only, with the service role | Reuses the workspace-scoped, not-deleted lookup | API (empty and unknown-only body: own, foreign, deleted, unknown), E2E |
| TL-06 | P1 | FIXED | Type not selected or mapped; form defaulted to `custom` and sent every field | Type returned and mapped; only changed fields are sent; no `custom` fallback | API for all 7 types, component, E2E |
| TL-07 | P1 | FIXED (see SE-1) | Bare storage path served as the URL | Batched 15-minute signed URLs on every read, including the dashboard; database keeps the path | Unit, API, component, E2E (`naturalWidth > 0`, emulated Storage) |
| TL-02 | P2 | FIXED | Supabase `error` ignored | Every query checks it, logs and fails | Unit, injected failure per operation |
| TL-04 | P2 | FIXED | Date-only cursor; re-sort across sources | `(date, id)` keyset per source; order-preserving merge | API walk at several page sizes, equal dates and timestamps |
| TL-08 | P2 | FIXED | Read, then overwrite the array | `append_milestone_photo` database function | API: 8 parallel, 5 rounds; foreign and deleted rows |
| TL-16 | P2 | FIXED | One page fetched; loaded count shown as total | Infinite query, "Load older", count labelled "events loaded" until complete | Component, E2E with 55 entries |
| TL-17 | P2 | FIXED | No error or paused state | Error and offline states with retry; empty state only on success | Component, E2E (500 and network failure) |
| TL-18 | P2 | FIXED | Timeline query not invalidated | Complete, archive, delete, rename and restore invalidate timeline and dashboard | E2E without reload |
| TL-25 | P2 | FIXED | Query selected `status = completed` only | Includes archived events that have `completed_at` | API (archive, delete, restore, never-completed), E2E |
| TL-03 | P3 | FIXED | No query validation | Zod schema; 400 | API, including injection-shaped cursor |
| TL-05 | P3 | FIXED | "Page is full" treated as "more exist" | Fetch `limit + 1` per source | Unit, API |
| TL-09 | P3 | FIXED | No trim | `.trim()` on server and both forms | API, component |
| TL-10 | P3 | FIXED | Prefix check only | Path must be prefix plus one safe file name with extension; image MIME types only | Unit, API |
| TL-11 | P3 | FIXED | No existence check | Scoped lookup before issuing | Unit, API |
| TL-12 | P3 | FIXED | Read-time title and date de-duplication | Heuristic removed; optional one-time soft-delete migration 003 | API, including running 003 twice |
| TL-14 | P3 | FIXED | No duplicate check | Rejected inside the atomic append; 409 | API, sequential and concurrent |
| TL-19 | P3 | FIXED | Form state initialised once | Refilled on each open | Component, E2E |
| TL-23 | P3 | FIXED | Generic toasts; 404 ignored | Shared `userMessage`; 404 closes dialogs and refetches | Component, E2E |
| TL-24 | P3 | FIXED | No server or client invalidation | Both invalidated; server wait capped at 1 s | API, E2E |

Main files: `backend/src/services/milestone.service.js`, `milestone-photos.service.js` (new), `storage.service.js`, `dashboard.service.js`, `controllers/milestone.controller.js`, `validators/ledger.validator.js`, `frontend/src/pages/timeline/TimelinePage.tsx`, `components/milestones/MilestoneCard.tsx`, `pages/containers/*`, `utils/timelineCache.ts` (new).

### Existing tests changed

Six assertions in `milestone.service.test.js` described behaviour the audit reported as wrong (title/date de-duplication, date-only cursors, `has_more` on a full page, fetch size, read-then-overwrite append, response shape). They now assert the new contract.

### Contract changes

`next_cursor` values are `<date>|<id>` (a bare date is still accepted); invalid paging parameters are 400; deleting a missing milestone is 404 (was 204); a repeated photo confirm is 409; an unservable photo is `url: null, unavailable: true`.

## 7–8. Commands and results

Local stack: PostgreSQL 16, PostgREST 12.0.2, Redis, Node 22, Chromium. Supabase Auth and Storage are stand-ins.

| Command | Baseline | Final |
|---|---|---|
| `npm run test:unit` (backend) | 1239 passed | 1264 passed |
| `npm run test:integration` | 271 passed | 312 passed |
| `npm run test:ratelimit` | 3 passed | 3 passed |
| `npm run lint` (backend) | clean | clean |
| `npm test` (frontend) | 572 passed | 586 passed |
| `npm run typecheck` | clean | clean |
| `npm run build` (frontend) | not run | succeeded |
| `npx playwright test -c playwright.timeline.config.ts` | n/a | 9 passed |

The frontend has no lint script. The backend has no build or type-check step.

Sensitivity check: the new tests were also run against the original code. 37 of 40 integration tests and 12 of 14 component tests failed there (the concurrent edit/delete test was added afterwards).

Not run locally: the existing `e2e/`, `e2e-audit/` (other features) and `e2e-pwa/` Playwright suites. CI runs `e2e/` on the pull request. The Timeline E2E is **not** part of CI; it has its own directory and config so no other config picks it up.

## 9. Database migrations and permissions

- `002_append_milestone_photo.sql` (also folded into `001_schema.sql`): a `SECURITY INVOKER` function; execute revoked from `PUBLIC`, `anon`, `authenticated` and granted to `service_role`. Workspace and soft-delete conditions are inside the `UPDATE`. No rows change. Rollback: revert the app, then drop the function.
- `003_retire_legacy_completion_milestones.sql` (optional, once): soft-deletes only rows matching every trait the old completion code wrote, and records each id in `audit_log`. Preview the `SELECT` first; the rollback statement is in the file. Until it runs, legacy rows appear next to their completed event.
- Both were applied to a fresh local database. Neither was run against any hosted database.

### Data already affected (not auto-corrected)

TL-06 may already have overwritten types. These are only candidates; the original value cannot be recovered from this table:

```sql
SELECT id, workspace_id, title FROM milestones
 WHERE milestone_type = 'custom' AND updated_at > created_at AND deleted_at IS NULL;
```

Blank titles left by TL-09, for manual review:

```sql
SELECT id, workspace_id FROM milestones WHERE title !~ '\S' AND deleted_at IS NULL;
```

## 10. SE-1: storage privacy (UNVERIFIED)

- No Storage environment or credentials were available, so bucket configuration was not inspected.
- `.env.example` and `PRODUCT_OVERVIEW.md` call for a private bucket with 15-minute signed URLs.
- However, container cover photos and outcome files are built and stored as `/storage/v1/object/public/...` URLs. Those load only from a **public** bucket. If they display in production, the bucket is public, and milestone photos are then readable by anyone who knows an object path, with or without a signature.
- **To check:** Supabase dashboard → Storage → `kith-files` → "Public bucket".
- **If public:** making it private protects milestone photos but breaks those container files (and possibly other public-URL uses) until they are also moved to signed URLs. That is outside this Timeline change and should be planned first.
- What was verified: against a local private-bucket stand-in, uploads load through signed URLs and the public URL is refused.

## 11. Product decisions

- **A-1, photo removal or replacement:** not built. Recommended: an admin "remove photo" that atomically drops the array entry, audit-logs it and deletes the object after a grace period. Needs a decision on permanence.
- **A-2, future dates:** unchanged. No requirement forbids them, and planned family events are plausible.
- **A-3, audit logging:** implemented for create, update, delete and photo added, to meet the documented "every consequential write" promise. New actions are admin-only in the activity feed. Like other audit writes it is best-effort: a failed insert is logged and does not fail the request.
- **Unarchive:** no such action exists, although the overview called archive "reversible". The documentation now says so. Adding it is a product decision.

## 12. Non-blocking observations

All fixed: unknown or foreign `DELETE` returns 404; the photo write is workspace-scoped; preview object URLs are revoked; photos open through the safe-URL helper with `noopener,noreferrer`; ties are ordered by id.

## 13. Remaining risks and unverified areas

- Real Supabase Storage: signing, expiry, bucket policy and file-content verification need a staging check (upload, view, wait 15 minutes, try the public URL).
- Real Supabase Auth was not used.
- Old browser bundles (the app is a PWA) still send `custom` when editing until they update.
- Redis outage: milestone writes wait at most 1 s for invalidation (unit-tested). A live outage was not tested, and dashboard cache reads elsewhere may still wait for Redis. Database outage was only simulated by injected errors.
- Load: the largest paging test was 55 entries. No load test. The photos array has no count limit.
- Accessibility: roles and labels are tested; keyboard-only and screen-reader use were not.
- Timezones: a completion timestamp is ordered against a milestone date as UTC midnight; near day boundaries the displayed local date can differ. Unchanged and untested.
- Rate limiting was not tested for these routes.
- Rejected or duplicate uploads and deleted milestones can leave unreferenced objects in Storage.

## 14. Commit and remote

- Implementation commit: `18dc0187181a5228c6f241462a07b7de096a0097`
- Remote branch `fix/timeline-audit-remediation`: verified with `git ls-remote`.
- Pull request: https://github.com/Devpaul-01/Kith/pull/22 (not merged).
