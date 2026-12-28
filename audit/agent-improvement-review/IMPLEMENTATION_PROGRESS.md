# Kith Agent Improvement: Implementation Progress

Branch: `feat/ai-agent` (started from `1667f8d`). Source review: `KITH_AGENT_IMPROVEMENT_REVIEW.md` (same folder).

Status key: **Verified** = implemented and covered by tests I ran, with the evidence named.
**Implemented** = code is in but one layer was not exercised (named in the Limitations column).
**Deferred** = valid, not done in this pass (reason given). **Rejected** = decided against.
**Decision** = a product decision from the owner, recorded here.

Commands used for evidence (all from the repo root):

- Backend agent suite: `cd backend && npx jest tests/unit/agent --silent`
- Backend unit project: `cd backend && npx jest --selectProjects unit --silent`
- Frontend: `cd frontend && npx vitest run`
- E2E: `cd frontend && npx playwright test` against a local Postgres 16, Redis and `@supabase/lite` (see `docs/e2e-local-setup.md`)

## 1. Implemented

| ID | Recommendation | Validation decision | Status | Commit | Tests | Limitations / remaining |
|---|---|---|---|---|---|---|
| B-01 (V-2) | Stop logging read-tool results and parameters | Approved | Verified | `f318a51` | `read-tools.test.js` asserts logged fields contain no result or parameter values | None |
| U-01 (V-1) | Release the reservation when the provider did no work | Approved | Verified | `00106e7` | `budget.test.js`, provider tests | Reservations for requests that did reach the provider are still settled as before |
| A-01 (V-5) | One repair attempt for malformed tool arguments | Modified: formatting errors only; permission/unknown-key errors still fail closed; max 1 per tool and 2 per turn | Verified | `d80c191` | `read-loop.test.js`, `target-resolution-loop.test.js`; many existing loop tests were updated because a bad call now gets one repair instead of ending the turn | Repair is not offered for `unrecognized_keys`, deliberately |
| A-02 (V-6) | Wrap up when the step/tool limit is reached | Approved | Verified | `3428382` | `read-loop.test.js` | The wrap-up call carries no tools, so the model cannot keep reading |
| D-7 | Skip the picker for a single low-risk match | Modified: auto-bind already existed for some tools; extended to `update_task`, `add_dispute_note`, `mark_notification_read`. Money and delete tools unchanged | Verified | `4c51ab9` | `target-resolution.test.js`, `target-resolution-sources.test.js` | Money/delete always show the picker, by design |
| F-01 (V-3) | `viewed_container_id` | **Decision: not built, removed entirely** | Verified (removed) | `0f08022` | `chat-input.test.js` now asserts the field is rejected. `viewed-container.test.js` (155 lines) was deleted because it only tested the feature that was removed | None |
| F-02 / F-03 (V-4) | Role-aware empty state and starter prompts the tools can answer | Approved | Verified | `04dcd1e` | Vitest component tests; Playwright `assistant.spec.ts` "uses a starter prompt" passes | None |
| C-01 | Compact replayed history | Approved. Saved turns stay whole; only what is sent to the model is compacted | Verified | `09fa371` | `history-replay.test.js` (10 tests) | Real token savings not measured against a live model |
| C-02 | Trim per-call tool overhead | Approved, target partly met | Verified (partial target) | `489c629`, adjusted in `81576a6` | `tool-overhead.test.js` byte budgets | Admin baseline 36.5 KB to 30.9 KB (target was 25 KB), member 22.6 KB to 20.0 KB. The two new read tools account for about 2 KB. Further cuts would need schema changes or merging tools, which I did not do |
| U-02 | Per-member share of the allowance | **Decision D-3: about 50%** | Verified | `9b0e0d0` | `budget-limits.test.js` (real Lua via ioredis-mock), `chat-route.test.js` | Solo workspace member gets only the share unless `AGENT_MEMBER_SHARE=1` |
| U-03 | Global provider ceiling | Approved | Verified | `9b0e0d0` | `budget-limits.test.js` | Off unless configured. Not tested against a real Redis server |
| U-04 | Admission check before a turn starts | Approved | Verified | `9b0e0d0` | `budget-limits.test.js` | `AGENT_MIN_TURN_TOKENS=20000` is an unmeasured estimate |
| F-04 / D-9 | Usage visibility; admins see per-member usage | **Decision D-9** | Verified (backend) / Implemented (UI) | `ce24d0e`, `8d8ffe4` | `usage-route.test.js` (8), `usage.test.tsx` | The admin panel is covered by component tests, not a Playwright test |
| T-01 | `list_my_tasks` | Approved | Verified | `804b6d6` | `list-my-tasks.test.js`, `task.service.test.js` | Members cannot list another member's tasks (403) |
| T-02 | `get_contribution_report` | Approved. Workspaces have no timezone, so periods are UTC days and are echoed back | Verified (unit) | `540cacd`, `81576a6`, `34ab5f4` | `contribution-report.test.js` (29) | Not run against a real database with data. Refuses ranges over 20,000 rows |
| B-03 | Duplicate-payment guard | Modified: the ledger domain already refuses same-amount duplicates within 10 minutes, so the check was added at card-draft time to fail early with a clear message | Verified | `49b5cdf` | ledger-proposal and ledger-on-behalf tests | No new rule, only earlier feedback |
| B-02 | Retention, with immediate user deletion | **Decision D-2: 90 days configurable; immediate deletion** | Implemented | `1e13318`, `7ace1af`, `ffbae63` | `retention.test.js` (23), `retention-job.test.js` (4) | Unit tests use a mocked client; a one-off manual run against a real local Postgres matched the design (see report section 12). Immediate deletion already existed (`DELETE /agent/conversations/:id`). Export coverage not changed |
| D-1..D-9 docs | Settings and data-terms note | **Decision D-5: document only** | Implemented | `6e934d6` | n/a | Env vars and the free-tier data-terms risk are in `backend/src/agent/README.md` and `.env.example` |

## 2. Deferred (valid, not done in this pass)

| ID | Why deferred |
|---|---|
| T-06 expenses via the agent | **Decision D-8**: admin only. The check the review asked for failed: container and member totals do not filter on `entry_type`, so an expense recorded against a member counts as money that member paid. The ledger needs to separate expenses first. Not built. |
| A-04 overall turn deadline | Not started. |
| A-05 refresh an expired card | Not started. |

## 2b. Built 2026-12-27 (branch `feat/agent-write-tools`)

| ID | Status | Commits |
|---|---|---|
| T-03 | Verified (integration tests over real HTTP, Postgres, Redis; model scripted) | 25d08ba, c5bd997 |
| T-04 | Verified (integration tests over real HTTP, Postgres, Redis; model scripted) | 5637ae1 |
| T-05 | Verified (integration tests over real HTTP, Postgres, Redis; model scripted) | 0483e7d |
| T-07 | Verified (integration tests over real HTTP, Postgres, Redis; model scripted) | 1480a64 |
| T-08 | Verified (integration tests over real HTTP, Postgres, Redis; model scripted) | 6600f52 |
| T-09 | Verified (integration tests over real HTTP, Postgres, Redis; model scripted) | 6600f52 |
| T-10 | Verified (integration tests over real HTTP, Postgres, Redis; model scripted) | 0483e7d |
| T-11 | Verified (integration tests over real HTTP, Postgres, Redis; model scripted) | 5637ae1, c86109d |
| Pre-existing: container targets returned 400 | Fixed | 84b1575 |

## 2c. Built 2026-12-28 (branch `feat/agent-followups`)

| ID | Status | Commit | Tests | Limitations |
|---|---|---|---|---|
| V-7 | **Decision: continue without the old context.** Verified | `e50781e` | `followups-history.test.js` | The model forgets the damaged history. Damaged approval references are never trusted; approval records are untouched |
| A-03 | Verified | `e6f9eab` | `followups-reliability.test.js` | Reads only; results are added in the order requested |
| U-05 | **Decision: normal limits, per server.** Verified | `0c9a670` | `budget.test.js`, `followups-reliability.test.js` | Counters are per process and reset on restart, so N servers allow up to N times the limit while Redis is down |
| X-01 | Verified | `dce109b`, `bb49f90` | existing loop and contract tests | Selection schemas and loading are each defined once. The per-selection validity checks in the tool loop were left as they are |
| P-01 | Verified (unit) | `1fdeaaa` | `attention-tools.test.js` | Admin only. Overdue covers dated event targets, not recurring cycles |
| P-02 | **Decision: announcements editable in chat.** Implemented (prompt) | `55c7ed9` | prompt text asserted | Reminders keep fixed wording. Draft quality not tested with a live model |
| P-04 | **Decision: all pending payments, with or without proof.** Verified | `cc5cd13`, `20e347a` | `agent-bulk-confirm.routes.test.js` | Admin only, one event or pool, at most 20, disputed excluded, typed confirmation. A new pending payment makes an open card stale |
| B-04 | Verified | `f8ddb87` | `agent-outcome-check.routes.test.js` (15), one component test | Covers creating a container, task, own or on-behalf contribution, confirming one or all payments, and announcements. Other tools still ask the user to check. An announcement counts as sent once any recipient has it, as before |
| P-03 | Implemented | `86a53fd` | component test | Only after creating an event or pool. Each button starts a message; the assistant still looks the name up and the person picks it |

## 3. Rejected / not built by decision

| ID | Reason |
|---|---|
| V-01 voice input | **Decision: do not build.** |
| Candidate card for low-risk tiers | **Decision: avoid.** Low-risk single matches auto-bind instead (D-7). |
| `viewed_container_id` | **Decision: remove.** Done (F-01). |

## 4. Verification summary (final pass)

See `IMPLEMENTATION_REPORT.md` section 10 for the numbers and for what could not be run.
