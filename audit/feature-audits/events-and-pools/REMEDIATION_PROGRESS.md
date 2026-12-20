# Events & Pools — Remediation Progress

Source audit: `FEATURE_AUDIT_REPORT.md` (audited commit `01ae5e3`, branch `main`). The original report is not modified.
Base commit for this work: `01ae5e3`. All commits are on local `main`.

**Legend** — Verified: how the finding was independently checked. Test: the regression test that fails without the fix.
"Unit" = Jest (`npx jest --selectProjects unit`), "SQL" = real-Postgres script in `backend/tests/sql/`, "FE" = Vitest.
"Integration/E2E not run": the PostgREST binary could not be obtained in this environment (see REMEDIATION_REPORT.md §7), so the auditor's integration and Playwright suites were not executed here.

| ID | Sev | Root cause (verified in code) | Verified | Fix | Regression test | Result | Commit | Remaining |
|---|---|---|---|---|---|---|---|---|
| EP-01b | P0 | `_sendToRecipient` looked recipients up by id only | Code read + unit repro | Recipient lookup also filters `workspace_id` | Unit `notification.service.test.js` | Pass | `9b1176d` | — |
| EP-01 | P0 | `addParticipantsFromGroup` never checked the group's workspace; members not filtered | Code read + unit repro | Group + members scoped to workspace; container must be active; DB trigger blocks cross-workspace participants | Unit + SQL `005` | Pass | `d33bec9` | — |
| EP-02 | P0 | `getTargetHistory` queried by participant id only | Code read + unit repro | Scoped via container (404 otherwise) | Unit | Pass | `d33bec9` | — |
| EP-03 | P2 | `overrideCycle` did not validate `member_id` | Code read + unit repro | Member must be a participant of the container; DB trigger | Unit + SQL `005` | Pass | `d33bec9` | — |
| EP-24 / E2E-06 | P1 | Outcome file `url` stored and rendered unvalidated (`javascript:`) | Code read + unit repro | Server resolves only paths under `workspaces/{ws}/outcome/{container}/…` and rebuilds the URL; UI opens/embeds only safe https URLs | Unit (storage, container, validator) + FE `safeUrl`, `ContainerCompletedCard` | Pass | `b300d02`, `507dedb` | Legacy rows already holding bad URLs are neutralised on render only (not rewritten) |
| EP-25 | P2 | Cover photo `url`/`path` accepted verbatim (incl. `../`) | Code read + unit repro | Same resolver (`covers` folder), `path` required | Unit | Pass | `b300d02` | — |
| EP-11 | P1 | Ledger accepted contributions/expenses on closed, deleted or money-disabled containers | Code read + unit repro | App check + `BEFORE INSERT` trigger (SQLSTATE `KT409`) | Unit + SQL `006` | Pass | `af2192d` | Back-dated admin money on a *completed* event is now refused (product decision D1) |
| EP-12 | P1 | Confirm possible after participant removal / container deletion | Code read + unit repro | `confirmEntry` blocks deleted containers; `removeParticipant` blocked while any paid/pending/disputed entry exists | Unit | Pass | `af2192d` | See SE-5 |
| EP-10 | P1 | Lifecycle job selected cycles of archived/completed/deleted pools | Code read + unit repro | Selects join `containers` and require active + not deleted; `ensureCycleTargets` likewise | Unit | Pass | `c8dd0d8` | — |
| EP-05 | P1 | Override row written, never applied to existing cycle targets | Code read + SQL repro | `apply_cycle_override_atomic` records the override and supersedes the target in one transaction | SQL `007`, Unit | Pass | `c44c335` | — |
| EP-06 | P1 | Same as EP-05 (adjust) | Same | Same; latest override wins | SQL `007`, Unit | Pass | `c44c335` | — |
| EP-07 | P1 | `set_contributor_target_atomic` only changed the standing target | Code read + SQL repro | Same transaction resyncs UPCOMING cycles (open/closed untouched) | SQL `007` | Pass | `c44c335` | Open cycle needs an explicit adjust (decision D2) |
| EP-09 | P1 | Pending payment counted as unpaid at close, then confirmed → carried debt remained | Code read + SQL repro | Ledger trigger releases the covered part of the carry-forward once (`released_amount`) | SQL `007` | Pass | `c44c335` | — |
| EP-13 / E2E-02 | P2 | `addParticipants` selected the container without `recurrence_cadence`, so the sync never ran | Code read + unit repro | Select includes cadence | Unit | Pass | `7db2fc2` | — |
| EP-08 / 08b | P1 | All-time paid compared with one cycle's standing target | Code read + unit repro | Per-cycle expected (cycles that have started, carry-forward counted once); capped credit for progress | Unit | Pass | `9ba8c7c` | Events unchanged |
| EP-14 | P2 | Status check separate from UPDATE | Code read + unit repro | Conditional UPDATE (`status='active'`, not deleted) → 409 for the loser | Unit | Pass | `1021f1a` | Real concurrency (N parallel requests) only covered by the conditional-update contract, not a load test |
| EP-15 | P2 | RPC had no duplicate check | Code read + SQL repro | RPC check + partial unique index (created only if no duplicates) | SQL `008`, Unit | Pass | `a1820e3` | Existing duplicates (if any) must be cleaned, then re-run migration 008 |
| EP-18 / E2E-04a | P2 | Ambiguous PostgREST embed + ignored error | Code read + unit repro | FK-hinted embed, error surfaced | Unit | Pass | `f4d170b` | Not exercised against a real PostgREST here |
| E2E-04b | P2 | Page read `currency`, API sends `budget_currency` | Code read | API falls back to workspace currency; page reads `budget_currency` | Unit + FE `PublicContainerPage.test` | Pass | `f4d170b`, `4dd1a2c` | — |
| EP-20 / E2E-05 | P2 | No revoke; no re-copy once a token exists; archived pages stayed public | Code read | `DELETE …/public-link`; Copy/Turn-off buttons; archived → 404 | Unit | Pass | `f4d170b`, `4dd1a2c` | UI buttons have no component test (typecheck only) |
| EP-21 | P2 | Validators looser than the DB | Code read + unit repro | Shared `common.validator.js` (trim, NUL, money 0.01–999,999,999,999.99 / 2 dp, dates 1900–2200, `recurrence_days` ≤366, end ≥ start); error-handler maps DB data errors to 400 | Unit (validators, errorHandler) | Pass | `15b2315`, `5a4def1` | — |
| EP-22 | P2 | Unbounded generation loop | Code read + unit repro | 520 cycles per run; next run continues | Unit | Pass | `e89356c` | Start-date age policy not enforced (D5) |
| EP-23 | P3 | `addMonths` overflow chained | Code read + unit repro | Day-of-month anchored month math | Unit | Pass | `e89356c` | Existing drifted pools self-heal going forward only |
| EP-26 | P2 | `updateContainer` ignored status | Code read + unit repro | Archived → 422 | Unit | Pass | `5a4def1` | Completed stays editable (D4) |
| EP-17 | P3 | Completion also wrote a milestone; timeline lists the container | Code read + unit repro | No milestone on completion; legacy duplicates hidden in timeline | Unit | Pass | `0fa7ffe` | — |
| E2E-16 | P3 | `shouldUnregister` dropped unregistered checkboxes | Code read + FE repro | Removed; payload built per type; budget optional | FE `CreateContainerModal.test` | Pass | `31cc827` | — |
| E2E-17 | P3 | Raw zod enum text, unmarked required field | Code read + FE repro | "Category *" and friendly message | FE | Pass | `31cc827` | — |
| E2E-07 | P2 | Failed file had no remove button; Complete disabled | Code read + FE repro | Remove allowed, Complete retries | FE `CompleteContainerModal.test` | Pass | `ad6cb6d` | — |
| E2E-08 | P3 | Removal without confirmation | Code read + FE repro | `confirm()` | FE `ContainerParticipantsPage.test` | Pass | `55d7d0d` | — |
| E2E-10 | P3 | `> 0 ? … : 'Today'` | Code read + FE repro | `daysUntilLabel` | FE `date.test` | Pass | `55d7d0d` | — |
| E2E-13 | P2 | Container query not invalidated | Code read + FE repro | Invalidated with participants | FE `ContainerParticipantsPage.test` | Pass | `55d7d0d` | — |
| E2E-14 | P2 | Hidden `recurrence_days` coerced `''`→0 | Code read + FE repro | Preprocess; stale value never sent; errors toasted | FE `ConvertToRecurringModal.test` | Pass | `eb53760` | — |
| E2E-09 | P2 | Newest-first, no paging | Code read + unit repro | Open pinned on page 1; Pagination control | Unit | Pass | `1173a74` | Page control has no component test |
| E2E-12 | P3 | Sub-routes dropped header/tabs | Code read + FE repro | `ContainerTabsFrame` | FE `ContainerTabsFrame.test` | Pass | `77794df` | — |
| EP-19 | spec | `public_show_names` defaulted true vs "opt-in" | Docs vs code | Default false for NEW containers (migration 009, edit form) | none (default value) — SQL default verified manually | Verified in scratch DB | `9a1c3a5` | Existing rows unchanged (D3) |
| EP-04 | P2 (spec) | Docs say members see own targets; routes are admin-only | Code read | **Not changed** — needs a product decision (D6) | — | — | — | Open |
| EP-16 | spec | Archive "reversible" in UI wording; no unarchive | Code read | Edits to archived now fail loudly (422) instead of silently no-op; **no unarchive added** (D4) | Unit (EP-26) | Pass | `5a4def1` | Open decision |
| SE-1 | concern | Responses truncated at `db-max-rows` | Code read | `selectAll` paged reads for 4 sum-feeding queries | Unit `select-all.test` | Pass | `ea61944` | Other lists (ledger list, exports) use explicit pagination/not audited exhaustively |
| SE-2 | concern | Public URL for a private bucket | Code read | Not changed — needs production infra check | — | — | — | Open |
| SE-3 | concern | Gap until cron | Code read | EP-13 fix removes the gap for the add-participant path | Unit | Pass | `7db2fc2` | Cron timing unverified |
| SE-4 | concern | No CSP | Config read | Baseline headers added; **no CSP** | — | — | `019adb5` | Open |
| SE-5 | concern | Pending entries don't block deletion | Code read | Remove-participant guard widened; container delete unchanged (soft delete, restorable) | Unit | Pass | `af2192d` | Documented |
| lint | — | unused arg introduced by EP-17 change | `npm run lint` | removed | lint | Pass | `2d12419` | — |
