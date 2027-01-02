# Kith profile pictures: implementation report

## Summary

Profile pictures now show wherever a person is named, including the public event page.
The UI/UX and motion redesign in the original brief was cancelled and is not part of this work.

**Root cause.** Only the auth service turned a stored avatar path into a loadable URL, and only for
your own account. No other response sent a picture. Member screens read `avatar_url`, which the API
never returned; other screens had nothing to read.

## What changed

- **Backend.** `avatar.service.js` resolves pictures for a whole response with one member query (per
  100 people) and one signing call. Member, participant, ledger, task, group, invite, search,
  summary, dispute, activity and dashboard responses use it. The dashboard adds pictures after its
  cache is read.
- **Public page.** `GET /v1/public/containers/:publicToken/avatars/:participantId` streams the image,
  so no storage path or user id is exposed. It re-checks that names are shown, the participant is not
  excluded and the event is not archived or deleted.
- **Frontend.** `Avatar` keeps one size while loading and on failure, falls back to initials, and can
  be silent to screen readers when the name is beside it. `AvatarGroup` is new. Changing your picture
  refreshes loaded lists.

## Privacy rules

- Only a file in that same user's avatar folder is ever signed.
- External pictures are limited to Google's image host, because the value comes from user-editable
  sign-up data.
- Removed members, deleted accounts and proxies show initials.
- Public pictures appear only when the organiser turned on contributor names.

## Coverage

Browser = `frontend/e2e-avatars/verify.mjs`, which compares the loaded bytes with that person's file.
Screenshot = visible in `updated/`. Before this work none of these showed another person's picture.

| Location | Implementation | Tests | Verification |
|---|---|---|---|
| Member list | `avatar_url` | shared resolver unit only | Browser, screenshot |
| Member detail, proxy manager, change history | `avatar_url` and related | shared resolver unit only | Screenshot (detail) |
| Member engagement | `avatar_url` | shared resolver unit only | Screenshot |
| Event participants | `avatar_url` | shared resolver unit, page test | Browser, screenshot |
| Event summary | `avatar_url` | shared resolver unit only | Browser, screenshot |
| Ledger (contributor, recorder, confirmer) | three fields | shared resolver unit only | Screenshot |
| Tasks | assignee, creator | shared resolver unit only | Screenshot |
| Groups and group dialogs | `avatar_url` | shared resolver unit only | Screenshot (group cards) |
| Disputes (list, detail, notes) | per person | shared resolver unit only | Screenshot |
| Activities | `actor_avatar_url` | unit, integration shape (not run) | Browser, screenshot |
| Dashboard (pending, deadlines, overdue, activity, engagement) | per person | unit | Screenshot (partly) |
| Search results | `avatar_url` | shared resolver unit only | Screenshot |
| Invites, target dialogs, bulk task chips | per person | types only | Not visually checked |
| Public event page | image endpoint | endpoint unit, page test | Browser, screenshot |

## Visual verification

`baseline/` and `updated/` hold screenshots at desktop (1440x900) and mobile (390x844), with tablet
(834x1112) for the main routes. The final run recorded no console errors, failed requests or
horizontal overflow.

## Test results

| Check | Before | After |
|---|---|---|
| Backend unit | 1640 passed | 1654 passed |
| Frontend (Vitest) | 827 passed | 835 passed |
| Browser checks | none | 9 passed |
| Type check, production build | not recorded | pass |
| Backend integration | not run | **not run** |

Integration tests need PostgREST, which was not available. Three exact-key assertions were extended
with the new picture field; they have not been executed. CI runs them on a pull request to `main`.

## Local environment caveats

Testing used `@supabase/lite`, not hosted Supabase. `e2e-avatars/storage-compat.mjs` fills gaps in
its signed URL, batch signing and embedding behaviour, and two partial unique indexes on
`contributor_targets` were removed from the **local test copy** of the schema only. Hosted Storage
signing and Google sign-in pictures have not been exercised.

## Remaining issues

- No pictures in native dropdowns (browsers cannot draw them), notifications (no actor stored) or
  timeline entries (no people shown).
- A signed picture URL contains the user's id in its path. Only workspace members receive it.
- Each public picture is one request, so a very long contributor list could reach the app-wide rate
  limit. Missing pictures would show initials.
- The public page expects `cover_photo_url`, which the API does not send. Unrelated, not changed.
- Whether the production storage bucket is private was not checked.

## Delivery

Branch `feat/profile-pictures`, not merged. Commits are authored by Devpaul-01.
