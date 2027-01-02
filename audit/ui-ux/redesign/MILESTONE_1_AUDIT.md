# Kith UI/UX: Milestone 1 audit

Date: 2027-01-02. Baseline commit: `a754183` (`main`). Branch: `feat/ui-ux-refresh`.
No application code changed in this milestone.

The earlier report in `audit/ui-ux/` covers profile pictures only; its UI redesign was cancelled.

## 1. How this was inspected

Local stack from `docs/e2e-local-setup.md` (`@supabase/lite`, Redis, real backend, Vite), seeded through
the real API with `e2e-avatars/seed.mjs`.

Local-only differences from production:

- `e2e-avatars/storage-compat.mjs` in front of lite, `EXPERIMENTAL_STORAGE=1`, bucket created by hand.
- The two partial unique indexes on `contributor_targets` removed from the **local copy** of the schema.
- `@sparticuz/chromium` (Playwright's download host is blocked) and a local copy of Plus Jakarta Sans.

| Evidence | Location |
|---|---|
| Routes at 1440, 834 (main routes) and 390 | `baseline/{desktop,tablet,mobile}/` |
| 360px, dialogs, validation, empty, loading, error, edge pages | `baseline/extra/` |
| axe, overflow, target size, focus data | `baseline/extra/probe.json` |
| Probe script | `frontend/e2e-ui/audit-probe.mjs` |

Not inspected: Google sign-in, auth callback, a valid invite page, a real password-reset link, push
prompts and installed-app screens, member-only (non-admin) views, most destructive confirmations and
edit dialogs, animation timing, real devices, other browser engines.

## 2. Scope

Routes: landing; login, signup, register, verify email, forgot and reset password, callback; invite and
public event; workspace select and create; dashboard; events list, event overview, ledger, tasks,
participants, cycles, summary; members, member detail, engagement; groups; disputes list and detail;
timeline; activities; notifications; profile, workspace and notification settings.

Design system: Tailwind tokens in `tailwind.config.js` (blue `#2563EB`, slate text and borders, violet
accent, Plus Jakarta Sans, three shadows); 22 files in `components/ui`; Radix is used for the modal only.

## 3. What already works (keep)

- One clear brand: blue, slate neutrals, white cards on an off-white page.
- `Input` and `Select` wire labels, errors and hints correctly. Modals close on Escape.
- Dashboard has a first-run checklist; several lists have good empty states.
- The landing marquee and scroll reveal already respect reduced motion.
- No page-level horizontal overflow at 360px.

## 4. Findings

### High

| # | Finding | Evidence |
|---|---|---|
| H1 | Container tabs are cut off on phones. "Summary" is off screen with no visual cue, and tab rows in settings are clipped the same way. | `extra/360-ledger.jpg`, `360-workspace-settings.jpg`, `probe.json` |
| H2 | Icon-only buttons with no accessible name (participant row menu, notification switches, mobile menu). axe "critical", 23 screen/viewport checks. One unlabelled select in New Task. | `probe.json` `button-name`, `select-name` |
| H3 | Text contrast fails on 18 screen checks, e.g. `text-success` / `text-green-600` small text. | `probe.json` `color-contrast` |
| H4 | Loading, empty and error handling differ per page: bare spinners (42 uses) against 6 `Skeleton` uses; three different error layouts; the dashboard shows "Request failed with status code 500". | `extra/loading-*`, `error-*` |
| H5 | Small touch targets: many icon actions are under 32px (15 of 44 controls on the ledger at 360px). | `probe.json` `smallTargets` |

### Medium

| # | Finding |
|---|---|
| M1 | Page width changes between screens (`max-w-2xl` to `6xl`), so titles jump sideways. Ledger, tasks and participants are indented again inside the container frame. |
| M2 | Dashboard hierarchy: three large count tiles come first, while "Pending confirmations" (the action) sits below. Card grid leaves ragged gaps. |
| M3 | Action rows wrap badly on phones ("Add Member", "Recently deleted"); the Invite button loses its right margin at 360px. |
| M4 | Engagement table scrolls sideways on phones with columns cut off. |
| M5 | Status colour meaning: an **open cycle** is red, the same as disputed and overdue. |
| M6 | Emoji used as UI icons (26 source matches) beside Lucide icons. |
| M7 | Form controls are inconsistent: 6 native `select`s and 17 raw `input`s beside the shared ones (signup country, task assignee, ledger filter). |
| M8 | Raw values reach users: `public_show_names` in Activities; `25000.00 NGN` in notification text (server-generated). |
| M9 | Almost no motion or feedback in the app: dialogs, menus and drawer have no designed enter/exit. |
| M10 | Radius and button styles drift (`rounded-lg` 123, `rounded-xl` 64, `rounded-2xl` 30; 40 raw `button`s). |
| M11 | Public event and bad-link pages are very bare: a single line of text and no way forward. |
| M12 | Landing logo renders as "ki th" (`gap-1` splits the word). |
| M13 | Landing page is very long (about 12,000px at 1440) with several screenshots too small to read. |

### Low

- "1 admins · 1 proxies" plural error.
- Cycles list reads 1, 4, 3, 2.
- Dispute detail gives "Resolve" a solid red, destructive style.
- Landing, auth and public pages have no `main` landmark.

### Bundle

Main chunk 198 kB (65.6 kB gzip), React 207 kB (67.6), forms 81 kB (22.3), CSS 47.9 kB (8.8).
`recharts` is a dependency that no source file imports.

## 5. Baseline test results (untouched code)

| Check | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm test` (Vitest) | 835 passed, 98 files |
| `vite build` | pass |
| Playwright `e2e/` | 52 passed, 1 failed, 3 skipped, 4 did not run |
| Backend tests | not run |

The failure is `disputes.spec.ts:127` (error alert / retry). CI passed on `a754183`, so the local stack
is the likely cause; this is not proven. Without `SUPABASE_SECRET_KEY` and `SUPABASE_URL` set, the
notification specs fail on setup.

## 6. Proposed plan

Direction: same brand, calmer and more exact. The one distinctive element is a single **record row**
for money and people (who, amount in tabular figures, status, action) shared by ledger, dashboard,
participants, disputes and cycles. Everything around it stays quiet.

| Milestone | Work |
|---|---|
| 2. Shared system | Type, spacing, radius and page-width rules; `PageHeader`, record row, scrollable tabs with edge cue, icon button with required label, switch, skeleton/empty/error states; contrast-safe text shades added beside existing tokens; H2, H3, H5; unit tests. |
| 3. Landing | Tighter length, legible product visuals, logo fix, hero and section hierarchy, mobile pass. |
| 4. Application | Apply the system per area: dashboard, containers and ledger, members and groups, disputes and activity, settings, auth and public pages. |
| 5. Motion | CSS transitions on Radix state first; add Motion only if list or layout animation needs it. Reduced-motion tests. |
| 6. Verification | Full tests, before/after screenshots, final report. |

Each milestone stops for approval.

## 7. Decisions needed

1. **Public page status.** The API marks a part-payer as `pending`, so someone who paid ₦60,000 of
   ₦100,000 reads "Pending". Changing it means a backend contract change. Proposal: leave it, and
   record it as a follow-up.
2. **Text colours.** Proposal: keep every existing token and add darker shades for small success,
   warning and danger text.
3. **Open-cycle colour.** Proposal: blue or green for open; red stays for disputed and overdue.
