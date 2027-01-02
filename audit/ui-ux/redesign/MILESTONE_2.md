# Milestone 2: shared design system

## What changed
- **Tokens:** added `success-text`, `warning-text` and `danger-text` shades for AA contrast. Existing brand values are unchanged.
- **Status colours:** open cycles are blue. Red stays for disputed and overdue.
- **New components:** `IconButton` (label required; 36px with a mouse, 44px on touch), `Switch`, `ScrollRow`.
- **Updated components:** Button, Tabs (tab roles and arrow/Home/End keys), Modal (short transitions, off under reduced motion), form fields, Skeleton, EmptyState, ErrorState.
- **Adoption:** icon-only buttons are named, list spinners are skeletons, and the dashboard error no longer shows a raw status code.
- **Added but not yet used:** `Page`, `PageHeader`, `RecordRow` (Milestone 4).

`ScrollRow` follows the behaviour of [21st.dev Fade Scroller](https://21st.dev/@goosen-x/components/gooseui-fade-scroller); no code was copied. No new dependencies.

## Checks
| Check | Before | After |
|---|---|---|
| Typecheck | pass | pass |
| Vitest | 835 passed | 852 passed |
| Playwright | 52 passed, 1 failed, 3 skipped, 4 did not run | same |
| axe colour contrast (screen checks) | 18 | 0 |
| axe unnamed buttons (screen checks) | 23 | 0 |
| axe unnamed selects | 1 | 0 |
| Controls under 32px at 360px | 98 of 695 | 18 of 706 |
| Main JS chunk, gzip | 65.63 kB | 66.98 kB |
| CSS, gzip | not recorded | 9.50 kB |

The one Playwright failure (`disputes.spec.ts:127`) also happens on the untouched base commit in the same local stack. CI passed on that commit, so the local stack is the likely cause; this is not proven.

The "before" probe ran without touch emulation, so the small-control counts are not a strict like-for-like comparison. Backend tests were not run (no backend changes).

## Existing tests that were edited
- `statusColor.test.ts`: fallback badge text is `gray-600`, not `gray-500` (intentional contrast change).
- `ContainerParticipantsPage.test.tsx`: selects the button by its accessible name instead of a CSS class.
- `e2e/members.spec.ts`: four selectors use role `tab` instead of `button`.

## Still open
- Landing page axe findings (`main` landmark, landmark names): Milestone 3.
- `region` and heading-order findings, wrapping action rows on Members and Participants, native selects, emoji icons, page widths: Milestone 4.
- Touch sizes were checked in Chromium emulation only, not on a physical phone.

## Screenshots
`baseline/` (before) and `milestone-2/` (after).
