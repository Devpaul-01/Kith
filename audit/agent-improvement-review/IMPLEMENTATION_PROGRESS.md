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
| T-03 `update_task_details` | Write tool. Needs a proposal service, validator, presenter, card UI and tests. Not started. |
| T-04 `add_participants_from_group` | Same, and it fans out to many people, so it needs its own approval-card design. Not started. |
| T-05 `announce_to_workspace` | **Decision D-1** (tier 3, recipient count shown, daily cap) is recorded. Reaches many people and needs the card, cap and notification plumbing. Not started. |
| T-06 expenses via the agent | **Decision D-8**: admin only. Needs the ledger-service check the review asked for first. Not started. |
| T-07 milestones create/update | Experimental, low impact. |
| T-08 `restore_container` | Small, but needs a proposal service and card. Not started. |
| T-09 public link | Not started. |
| T-10 `remind_members` | Needs a new backend capability. Large. |
| T-11 smaller asymmetries | P3. |
| A-03 parallel reads | Low impact; touches the tool loop that A-01/A-02 just changed. |
| A-04 overall turn deadline | Not started. |
| A-05 refresh an expired card | Not started. |
| U-05 budget fail-open breaker | Not started. |
| P-01, P-02, P-03, P-04 | Product features that build on the write tools above. P-04 is experimental. |
| B-04 reconciliation for indeterminate outcomes | P3, not started. |
| X-01 consolidate `selected_*` plumbing | Large refactor, low value now. |
| V-7 stored-history anomaly throws 503 | Deliberately left. `extractProposalReferences` fails closed so a corrupt history cannot lose or forge a proposal receipt; the error already tells the user to start a new conversation. Changing it would weaken that guarantee for a Low-severity case. |

## 3. Rejected / not built by decision

| ID | Reason |
|---|---|
| V-01 voice input | **Decision: do not build.** |
| Candidate card for low-risk tiers | **Decision: avoid.** Low-risk single matches auto-bind instead (D-7). |
| `viewed_container_id` | **Decision: remove.** Done (F-01). |

## 4. Verification summary (final pass)

See `IMPLEMENTATION_REPORT.md` section 10 for the numbers and for what could not be run.
