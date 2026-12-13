# Kith audit: fix status

Companion to [KITH_PRODUCTION_READINESS_AUDIT.md](KITH_PRODUCTION_READINESS_AUDIT.md). The audit describes the build at `d1e1acc`; this file records what changed on branch `fix/audit-findings` and how each fix was checked. Every row below is a separate, reviewable commit (`git log audit/production-readiness..fix/audit-findings`).

## Decisions

- **One currency per workspace, no conversion.** Kith does not convert currencies. The server always books a payment in the workspace currency (`original_currency` = workspace currency, `base_amount` = the amount entered). The forms no longer ask for a currency. The workspace currency cannot be changed once money exists. (BUG-002, BUG-013, UX-006)
- **Corrections state the right amount.** An admin enters what the amount should have been; the server stores the signed difference. Corrections of expenses are stored the same way.
- **Disputes need an outcome.** "Payment valid" keeps the entry; "payment not valid" books a reversal. Only confirmed entries can be disputed. Wrong *pending* entries are rejected instead.
- **Four-eyes rule only when there is a second admin.** A sole admin can still run the workspace.

## Status by finding

| ID | Status | What changed |
|---|---|---|
| BUG-001 | Fixed | Correction = new amount; server computes the delta. Regression: probe F1, UI spec 06 (#3) |
| BUG-002 | Fixed | Server derives currency and base amount; currency fields removed from every form. F4 |
| BUG-003 | Fixed | Dispute needs an outcome; pending entries cannot be disputed; invalid outcome books a reversal. F3, F3b, UI spec 06 (#5) |
| BUG-004 | Fixed | Expenses are separated from contributions in every total (`spent_base`, `balance_base`). F2 |
| BUG-005 | Fixed | Editing a pending entry updates the amount used in totals. F5, UI spec 06 (#2) |
| BUG-006 | Fixed | Create-workspace defaults the family type and shows plain errors. |
| BUG-007 | Fixed | Blank note accepted. UI spec 06 (#1) |
| BUG-008 | Fixed | Payments link to the open cycle; every cycle has targets for every participant; paid members are not carried forward; notification names the pool. `recurring-probe4` all true |
| BUG-010 | Fixed | `AdminRoute` waits for the membership. Unit tests + UI spec 06 (#5) |
| BUG-011 | Fixed | One set of group totals from the server for every viewer (also fixed a case where non-admins saw only their own target in "expected"). |
| BUG-012 | Fixed | Summary tiles wrap long amounts; group figures are labelled separately from personal ones. |
| BUG-013 | Fixed | Currency locked once ledger entries or targets exist. F11 |
| BUG-014 | Fixed | Amounts must be 0.01 to 999,999,999,999.99 with at most 2 decimals. F6a–d |
| BUG-015 | Fixed | Same key + different payload is refused; keys are scoped to workspace and caller; the browser now sends a key. F8a–c |
| BUG-016 | Fixed | Summary shows "Paid X of Y" and "Not yet paid". |
| BUG-017 | Fixed | Login shows a persistent "session expired" or "signed out in another tab" notice. |
| BUG-018 | Fixed | Header fits 390px; logout lives in the profile page on phones. UI spec 06 (#7) |
| BUG-019 | Fixed | A bad pool URL says "We couldn't find this pool"; real failures offer a retry. |
| BUG-020 | Fixed | Dead `track-visit` call removed. |
| BUG-021 | Fixed | Copy feedback follows the right invite; the list shows a short label, not the raw token. |
| SEC-001 | Fixed | RLS on every table, anon/authenticated revoked (`migrations/002`). **Applied to the hosted project.** S1 |
| SEC-002 | Fixed | Logout revokes the access token server-side; other tabs sign out. S7, UI spec 04 |
| SEC-003 | Fixed | CSV cells starting with `= + - @` are neutralised. S9 |
| SEC-004 | Fixed | Peers see a whitelisted view of each other; contribution totals are self-or-admin. S3d |
| SEC-005 | Fixed | Public invite preview returns only pool name and type. |
| SEC-006 | Fixed (needs a deploy setting) | Stricter limits on refresh and per-account login; set `TRUST_PROXY_HOPS` to match the real proxy depth. |
| SEC-007 | Not changed | Token still lives in `localStorage`. Moving to httpOnly cookies is a larger change. Mitigated by SEC-002 and the XSS test (script payloads render as text). |
| SEC-008 | Fixed | 500s return a generic message and a request id. |
| SEC-009 | Fixed | CORS allows `X-Idempotency-Key`; the ledger form sends one per attempt. S11 |
| RISK-001 | Fixed | Admin cannot confirm their own entry when another admin exists. F10 |
| RISK-002 | Fixed | Confirm is conditional on status; the loser gets a conflict. F9 |
| RISK-003 | Mitigated | Limits are per account where possible; see SEC-006. |
| RISK-004 | Not changed | Cycle boundaries still computed in UTC. Needs a workspace timezone setting. |
| A11Y-001 | Fixed | Labels tied to Select/Input/Textarea, named icon buttons and close buttons, darker active-nav and placeholder text, keyboard-focusable scrolling region. axe: critical/serious violations 0 on dashboard, ledger, summary and the payment form (before: 2 critical + 1–3 serious on each). |
| UX-001 | Fixed | First-run checklist; a lone admin is no longer flagged "inactive". |
| UX-002 | Fixed (main flows) | `userMessage()` shows the server's sentence for 4xx and a friendly line for 5xx/network errors. Used on the ledger, disputes and workspace creation; other screens still use their old toasts. |
| UX-003 | Fixed | Correction modal rewritten. |
| UX-004 | Fixed | Reject action for pending entries; dispute outcomes. |
| UX-005 | Not changed | Password rules still appear only on error. |
| UX-006 | Fixed | Currency explained at workspace creation and in settings. |
| UX-007 | Fixed | Dispute list and detail show amount. |
| UX-008, UX-009, UX-010 | Not changed | Copy-only suggestions left for a product pass. |
| UX-011 | Fixed | Compact install banner on phones. |
| UX-012 | Partly fixed | Carry-forward notification names the pool; activity wording not changed. |
| F7c (near-duplicate) | Not changed | Heuristic UX suggestion; exact duplicates are still caught. |

Also found and fixed while verifying: add-participant sent targets in a shape the API ignored (targets set while adding people were dropped); the header profile button opened a route that does not exist; the first-run checklist read the wrong response field.

## Database changes applied to the hosted Supabase project (`Kith`)

1. `kith_lock_down_public_schema` (`migrations/002`): RLS on every table; anon/authenticated revoked; service_role granted.
2. `kith_resolve_dispute_with_outcome` (`migrations/003`): one **new** function, `resolve_dispute_with_outcome_atomic`, `SECURITY DEFINER`, executable by `service_role` only. No existing function or table was altered.

Deploy order: the DB changes are already live and additive, so the current backend keeps working; deploy this branch's backend, then the frontend. The backend needs the new function (003) for dispute resolution.

Advisors after the changes: only `rls_enabled_no_policy` (INFO, expected because all access goes through the service role), `function_search_path_mutable` (12 older functions, not touched), and `auth_leaked_password_protection` (a dashboard setting).

## Verification

- Backend unit tests: 993 pass; lint clean.
- Frontend: 371 unit tests pass; typecheck clean.
- API probes against the running stack (before/after in `audit-evidence/api` and `audit-evidence/after-fixes/api`): security probes all OK; financial probes all OK except F7c; recurring probe all true.
- Browser: `e2e-audit/06-regression.spec.ts` (7 checks driving the real UI and reading the database back) passes; onboarding, invites/roles, adversarial and axe specs pass. The original `02-money.spec.ts` reproduces the *old* forms and is kept as "before" evidence; it no longer applies to the current UI.
- Screenshots of the new behaviour: `audit-evidence/after-fixes/screenshots`.

## Not done

- Hosted `function_search_path_mutable` hardening (12 functions).
- Turn on leaked-password protection in the Supabase dashboard (Authentication settings).
- The hosted schema has 26 tables vs 23 in `migrations/`; the repo migrations should be reconciled with what is live.
- Remaining screens still using generic error toasts, password-rule hints, cycle timezone.
