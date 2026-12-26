# Kith Profile — Remediation Report

Source: `FEATURE_AUDIT_REPORT (4).md` (audit of commit `f919409`).
Base: `main` at `01dc9fb`. Branch: `fix/profile-remediation`.

## Executive summary

All 12 findings were addressed and have regression tests. The suites listed below pass.

**Not yet proven production-ready:** Supabase Auth and Storage were exercised only against local
stand-ins, and the new migration has not been run against the real database.

### Required before deploying

Run `migrations/005_profile_contacts.sql` on the existing database **before** the new API is live.
Without it, `PATCH /v1/auth/contacts/:id` fails and the one-primary rule is not enforced by the database.
It is re-runnable, deletes no rows, and where a user has several primaries of one type it keeps the
most recently created one as primary. Rollback statements are in the file header.

## Findings

Verification: each defect was confirmed by reading the current code. PROF-08 was also reproduced:
against the previous schema the new concurrency tests fail (10 simultaneous saves left 9 primaries).
The other findings were not separately re-run on the old code.

| ID | Root cause | Fix | Main tests |
|---|---|---|---|
| PROF-01 | `avatar_url` required a URL; the client sends a storage path | Accept only `users/<caller>/avatars/<file>`; check the object exists and is an image; then save | storage.avatar, auth.profile, profile.routes, E2E A/B |
| PROF-06 | The stored path was used as an image source | API returns a signed URL; initials shown if it fails to load | storage.avatar, profile.routes, Avatar, E2E A |
| PROF-03 | Bulk route did not check primaries | Request check plus partial unique index | validator, db, profile.routes |
| PROF-08 | Demote-then-insert with no lock | Per-user advisory lock plus the index | db concurrency, profile.routes |
| PROF-09 | Edit reused an upsert keyed on the value | `PATCH /contacts/:id` and `update_user_contact` | db, profile.routes, ProfileContacts, E2E C |
| PROF-02 | POST skipped validation | Shared schema: type, trimmed 1–200, boolean, label ≤80 | validator, profile.routes, E2E E |
| PROF-04 | Unique violation surfaced as 500 | Rejected as 400; database conflicts map to 409 | validator, profile.routes |
| PROF-10 | No bio error or limit in the form | Counter, `maxLength`, inline errors, server field errors | ProfileSettingsPage, E2E F |
| PROF-12 | Names stored, codes offered; short timezone list | Canonical forms (below); stored value always selectable | locale, ProfileSettingsPage, E2E F |
| PROF-11 | Unnamed icon buttons, plus icon for edit | Named buttons, pencil icon, focus ring, delete dialog | ProfileContacts, E2E G |
| PROF-05 | Loose schema | Path rule, ISO country, IANA timezone, trimmed bio | validator, locale |
| PROF-07 | Whole row returned | Explicit field whitelist on every user response | auth.profile, profile.routes |

Related fixes: malformed JSON now returns 400 (was handled as a server error); upload errors show the
server's message instead of Axios text.

## Product decisions

- **Country:** ISO 3166-1 alpha-2. Sign-up and register convert recognised English names and keep other
  text such as "Other". Profile updates reject unrecognised values. Existing rows are **not** rewritten;
  legacy names display correctly and change only when the person changes the field.
- **Timezone:** IANA identifiers, including `UTC`; raw offsets are rejected. Nothing is converted.
- **Avatar:** the database keeps the storage path (Google https URLs stay as they are). Responses carry a
  24-hour signed URL, which works for private or public buckets. A stored path is only signed for its owner.
- **Avatar cleanup:** after a successful change the replaced file is removed, plus unsaved uploads older
  than an hour. A failed save removes the new file after confirming the row does not reference it.
- **Contact editing:** same record and id; changing type or value resets verification. Concurrent edits
  are serialised and the last one wins. `POST /contacts` is still an upsert; the UI blocks duplicates.
- **Primary uniqueness:** partial unique index on `(user_id, type) WHERE is_primary` plus a per-user lock.
- **Profile form:** only changed fields are sent.

## Test results

| Suite | Before | After |
|---|---|---|
| Backend unit (Jest) | 1,239 passed | 1,368 passed |
| Backend integration incl. real PostgreSQL | 271 passed | 351 passed |
| Rate-limit | 3 passed | 3 passed |
| Frontend (Vitest) | 571 passed | 645 passed |
| Playwright profile journeys | not in repo | 17 passed |
| Backend lint, frontend type check and build | passed (build not baselined) | passed |

- **PostgreSQL:** real PostgreSQL 16. HTTP tests go through PostgREST 12.
- **Concurrency:** 2 and 10 simultaneous saves, 20 runs each, on separate connections, plus mixed
  upsert/edit/replace/delete runs.
- **Migration:** tested on a temporary database seeded with duplicate primaries, run twice; resulting
  functions and index match a fresh `001_schema.sql` install.
- **Playwright:** Chromium, production frontend build, real API and database; Auth and Storage are a
  local stand-in. Run instructions: `frontend/e2e-profile/README.md`. Not wired into CI.
- **Frontend lint:** the frontend has no lint script.

## Not verified / remaining

- Real Supabase Auth (GoTrue) and Storage: signed upload, permissions, bucket visibility, URL expiry.
  After deploying, upload a photo, reload, and replace it.
- The older `frontend/e2e` suite was not run locally.
- **Workspace avatars appear to have the same bug as PROF-01** (`workspace.validator.js` requires a URL,
  `AppearanceTab.tsx` sends a path). Read from code, not run; left unchanged as outside this feature.
- Bulk contact replace still recreates rows, so ids and verification are lost (existing behaviour; the
  current UI does not use it).
- A signed avatar URL expires after 24 hours; a tab left open longer falls back to initials until reload.
- The audit's own test files were untracked and not in the clone, so they were neither reused nor removed.

## Delivery

Remote: `github.com/Devpaul-01/Kith`, branch `fix/profile-remediation`, delivered as a pull request to
`main` (not pushed to `main`). Commit list and changed files are on the pull request.
