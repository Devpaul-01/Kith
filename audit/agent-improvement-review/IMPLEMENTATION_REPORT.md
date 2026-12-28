# Kith Agent Improvement: Implementation Report

Branch `feat/ai-agent`, from `1667f8d`. every commit is listed in section 13 (the last two add the e2e setup fix and these documents); all authored and committed as `Devpaul-01 <oluwaseyiogunsola90@gmail.com>`, none with a co-author or session trailer. Per-item detail and statuses are in `IMPLEMENTATION_PROGRESS.md`.

## 1. Executive summary

I validated each recommendation against the current code before building it. Some premises in the review were already out of date (auto-binding already existed, and the ledger domain already refused duplicate payments), so those items were modified rather than built as written.

Done: the critical correctness and privacy fixes (B-01, U-01), the agent-loop reliability fixes (A-01, A-02), history and tool-size cost reductions (C-01, C-02), a fair-share and global usage-limit system with admin per-member visibility (U-02, U-03, U-04, F-04, D-9), two new read tools (T-01, T-02), early duplicate-payment feedback (B-03), a conversation retention purge (B-02), and the frontend empty state and starter prompts (F-02, F-03). `viewed_container_id` was removed as you decided. Voice was not built.

Not done: the new write tools (T-03, T-04, T-05, T-06, T-08 and the rest of the Stage C write list), the P-series product features, and several small Stage D items (A-03, A-04, A-05, U-05). Each write tool needs its own approval card, validator, presenter and tests, and I preferred a smaller, fully tested set to a larger, thinner one. They are listed with reasons in section 14.

The work is a solid, tested batch, not the whole review. It is not a claim that the full roadmap is complete.

## 2. How recommendations were validated

Each one was checked in the code first: file, function and current behavior. Outcomes:

- **Modified (premise already partly true):** D-7 auto-bind (existed for some tools; extended only to three low-risk tools), B-03 (the ledger already blocks same-amount duplicates within 10 minutes, so I only added an early check when drafting the card).
- **Modified (design change):** A-01 repair is limited to formatting errors and fails closed on unknown keys; C-01 compacts only what is replayed to the model and never what is stored; T-02 uses UTC days because workspaces have no timezone.
- **Decided by you:** F-01 remove, V-01 not built, no candidate card for low-risk tiers, and D-1..D-9 as recorded in section 15.

## 3. Implemented recommendations

| ID | What | Commit |
|---|---|---|
| B-01 | Stop logging read results and parameters | `f318a51` |
| U-01 | Release reservation when the provider did no work | `00106e7` |
| A-01 | One repair attempt for malformed tool arguments | `d80c191` |
| A-02 | Answer from what was read at the step/tool limit | `3428382` |
| D-7 | Skip the picker for a single low-risk match | `4c51ab9` |
| F-01 | Remove `viewed_container_id` | `0f08022` |
| F-02, F-03 | Role-aware empty state, working starter prompts | `04dcd1e` |
| C-01 | Compact replayed history | `09fa371` |
| C-02 | Shorter tool descriptions | `489c629` |
| U-02, U-03, U-04 | Per-member share, global ceiling, admission check | `9b0e0d0` |
| F-04, D-9 | Usage endpoint and UI | `ce24d0e`, `8d8ffe4` |
| T-01 | `list_my_tasks` | `804b6d6` |
| B-03 | Early duplicate check on money cards | `49b5cdf` |
| T-02 | `get_contribution_report` | `540cacd`, `81576a6` |
| B-02 | Retention purge | `1e13318`, `7ace1af`, `ffbae63` |
| Docs | Settings and data-terms note | `6e934d6` |

## 4. Existing tools improved

- **Read-tool logging (B-01):** logs now carry the tool name and outcome, not the member's data.
- **Read-tool and creation descriptions (C-02):** 28 read-tool descriptions plus `create_container`, `create_member` and `select_target` were shortened. Measured tool JSON per call: admin 36.5 KB to 30.9 KB, member 22.6 KB to 20.0 KB (after the two new tools were added).
- **Update, dispute-note and notification tools (D-7):** a single match now binds directly. Money and delete tools still show the picker.
- **Ledger money cards (B-03):** the card is refused at draft time with a clear message if the ledger would reject it as a recent duplicate. The domain rule itself is unchanged.

## 5. New tools

- **`list_my_tasks`** (tier 1, any member): the caller's tasks across containers in one call, excluding deleted containers and tasks. Members cannot pass another member's id (403).
- **`get_contribution_report`** (tier 1): server-calculated totals for a period, split into confirmed, pending and disputed, in base currency plus unconverted original-currency totals. Scope is workspace, container or member. Members only ever get their own entries. Days are UTC and the exact range is echoed back. Ranges over 20,000 rows are refused rather than truncated.
- **`GET /agent/usage`** (endpoint, not a tool): percentages only; admins also get a per-member list.

## 6. Tools removed or restricted

- `viewed_container_id` removed from the request and from the tool-selection plumbing (F-01).
- No tool was removed from the agent's offering. `get_member_contribution_summary` and `list_ledger_entries` were checked for D-4: a member can read any member's contribution summary (the member detail page already shows this to every member) and only their own ledger entries. The agent matches the UI, so I changed nothing.

## 7. Agent behavior changes

- A bad tool call gets one repair attempt (max 1 per tool, 2 per turn) instead of ending the turn with a 502. Unknown keys and permission errors still fail closed.
- Reaching the step or tool limit ends with a final answer made from what was already read, using a call that carries no tools.
- Replayed history is compacted for the model; the saved conversation stays whole.

## 8. Frontend changes

- Role-aware empty state and starter prompts the tools can answer (F-02, F-03).
- Usage note at 80% of the member's share or the workspace allowance, reset time, and clearer cooldown copy for the new limit codes (F-04).
- Admin-only per-member usage panel in the conversation header (D-9).

## 9. Usage and cost controls

- `AGENT_MEMBER_SHARE` (default 0.5): each member's share of the workspace allowance. A solo-workspace member gets only that share unless it is set to 1.
- `AGENT_GLOBAL_TOKEN_LIMIT` and `AGENT_GLOBAL_TOKENS_PER_MINUTE` (off by default): a ceiling across all workspaces; a tiny per-minute value works as a kill switch.
- `AGENT_MIN_TURN_TOKENS` (default 20000): a turn is refused up front if the remaining allowance is below this. This number is an estimate I did not measure against real usage.
- Reservations now give back unused tokens when the provider did no work (U-01).

## 10. Backend, security and data handling

- No read-tool results or parameter values are logged (B-01).
- Retention: idle conversations are deleted after `AGENT_RETENTION_DAYS` (default 90; 0 disables), in bounded batches, skipping live leases and re-checking age at delete time. It runs inside the existing daily 02:00 UTC cleanup job; each task in that job runs even if the other fails. Users can still delete their own conversations immediately.
- One idempotent index was added to the existing schema file for the purge scan. Nothing is applied automatically and no production database was touched.
- Authorization is server-side throughout: new tools take the member and workspace from the authenticated context, never from model arguments.
- D-5: free-tier Gemini and Mistral data terms are documented as a risk in the agent README. No code changed. Please read those terms before sending member financial data to a free tier.

## 11. Tests added

More than 100 new tests plus many updated ones. New files in `backend/tests/unit/agent/`: `history-replay`, `tool-overhead`, `budget-limits` (about 25), `usage-route` (8), `list-my-tasks`, `contribution-report` (29), `retention` (23), `retention-job` (4); plus cases added to `read-loop`, `read-tools`, `target-resolution*`, `chat-input`, `chat-route`, the ledger proposal tests and `tests/unit/services/task.service.test.js`. Frontend: `tests/agent/usage.test.tsx` and updated component tests. `viewed-container.test.js` was deleted because it only tested the removed feature.

No test was weakened to hide a failure. Several existing tests were edited because behavior changed on purpose (for example, a bad tool call now gets one repair), and each edit is in the commit that changed the behavior.

## 12. Tests executed and results

| Check | Result |
|---|---|
| Backend agent suite (`tests/unit/agent`) | 205 suites, 9,597 tests passed |
| Backend full unit project | 275 suites, 11,838 tests passed |
| Frontend Vitest | 22 files, 234 tests passed |
| Frontend production build (`vite build`) | Succeeded |
| Frontend `tsc --noEmit` | 59 errors, the same 59 as before my changes, all in unrelated files; none in agent or assistant files |
| Playwright, `assistant.spec.ts` (desktop) | 16 of 16 passed |
| Playwright, full suite (72 tests, desktop and phone) | All 72 passed, 0 failures. The first run was cut off by an environment reset after 64 tests with no failures, so the rest (`tasks.spec.ts`, `assistant.mobile.spec.ts`, `app.mobile.spec.ts`) were re-run and passed |
| Retention purge against a real local Postgres (through the real PostgREST layer) | Four seeded conversations with messages: the 100-day-old one and the one with an expired lease were deleted with their messages; the recent one and the one with a live lease were kept. This was a one-off manual check, not a committed test |

Not run:

- **Backend integration tests** (`--selectProjects integration`): they need PostgREST via Docker, which is not available here. The retention purge got the one-off real-Postgres check above; the contribution report and the usage endpoint were tested with mocked database clients only.
- **ESLint:** the backend has an `eslint` script but no config in the repo.

Environment notes for reproducing the e2e run: Playwright's expected Chromium build was missing, so I pointed `PLAYWRIGHT_CHROMIUM_PATH` at the installed one. The e2e setup doc is out of date on one point: the backend must be started with `AGENT_PROVIDERS=groq` and `GROQ_MODEL` set, or every chat returns 503 `AGENT_PROVIDER_CONFIGURATION`. I did not change that doc in this pass. The local databases and servers I started were throwaway and used no real credentials.

One test-quality fix worth knowing about: my first `budget-limits` tests pinned a calendar date, but the Redis scripts use the real clock, so they started failing the next day. They now derive the current UTC day (`34ab5f4`).

## 13. Commit-by-commit

| Hash | Message |
|---|---|
| `f318a51` | fix(agent): stop logging read-tool results and parameter values |
| `00106e7` | fix(agent): release token reservation when the provider did no work |
| `d80c191` | feat(agent): return malformed tool arguments to the model for one repair |
| `3428382` | feat(agent): answer from what was read when a step or tool limit is reached |
| `4c51ab9` | feat(agent): skip the selection picker for a single low-risk match |
| `0f08022` | refactor(agent): remove the unused viewed_container_id feature |
| `04dcd1e` | feat(assistant): role-aware empty state with starters that work today |
| `09fa371` | feat(agent): replay compact history to the model and keep saved turns whole (C-01) |
| `489c629` | perf(agent): shorten read-tool and creation descriptions to cut per-call overhead (C-02) |
| `9b0e0d0` | feat(agent): cap each member's share, add a global ceiling and refuse turns that cannot finish |
| `ce24d0e` | feat(agent): add GET /agent/usage with per-member usage for admins |
| `8d8ffe4` | feat(assistant): show allowance use, reset time and an admin per-member usage panel |
| `804b6d6` | feat(agent): add list_my_tasks to read a member's tasks across containers in one call (T-01) |
| `49b5cdf` | feat(agent): refuse a money card the ledger would reject as a recent duplicate (B-03 modified) |
| `540cacd` | feat(reports): add contribution report domain service (T-02) |
| `34ab5f4` | test(agent): make budget-limit tests independent of the calendar date |
| `81576a6` | feat(agent): add get_contribution_report tool for period totals (T-02) |
| `1e13318` | feat(db): index agent conversations by last message time for the retention purge (B-02) |
| `7ace1af` | feat(agent): add configurable retention purge for idle conversations (B-02) |
| `ffbae63` | feat(agent): run the retention purge in the daily cleanup job (B-02) |
| `6e934d6` | docs(agent): document allowance, global limit and retention settings |

| `docs(e2e)` | docs(e2e): add the agent provider settings the scripted model needs |
| `docs(audit)` | docs(audit): add the agent improvement review, progress tracker and implementation report |

The hand-off message lists the final hashes and the push result.

## 14. Deferred and rejected

See `IMPLEMENTATION_PROGRESS.md` section 2 for each item and its reason. In short:

- **Deferred write tools:** T-03, T-04, T-05, T-06, T-07, T-08, T-09, T-10, T-11.
- **Deferred agent items:** A-03 parallel reads, A-04 turn deadline, A-05 card refresh, U-05 fail-open breaker, B-04, X-01, V-7.
- **Deferred product features:** P-01, P-02, P-03, P-04.
- **Rejected by your decision:** V-01 voice, candidate cards for low-risk tiers, `viewed_container_id`.

## 15. Product decisions

Made (as you said, "go with all your suggested options"): D-1 tier 3 with recipient count and daily cap (recorded, nothing built); D-2 90-day configurable with immediate user deletion (built); D-3 about 50% share (built); D-4 members ask about others' money only what the UI shows (checked, already true); D-5 document the risk only (done); D-6 voice not built; D-7 auto-bind low-risk only (built); D-8 expenses admin-only (recorded, nothing built); D-9 admins see per-member usage (built).

Still needing your input:

1. **Solo workspaces.** With a 50% share, a one-person workspace can only use half of its allowance. Do you want a solo exception, or is `AGENT_MEMBER_SHARE=1` for them acceptable?
2. **Retention vs data export.** The purge deletes conversations after 90 days. If users export their data, should assistant conversations be included? I did not change export.
3. **The 20,000-token admission default** (`AGENT_MIN_TURN_TOKENS`) is a guess. It should be tuned once you see real turn sizes.
4. **Gemini/Mistral data terms** (D-5) need a human read before real member data goes to a free tier.

## 16. Known limitations and risks

- C-02's 25 KB admin target was not reached (30.9 KB). Further savings need schema changes or merging tools, which I did not do.
- The contribution report and usage code were verified with unit tests and mocked clients, not against a real Postgres, and the budget Lua scripts ran on ioredis-mock rather than a real Redis server. A real-database and real-Redis check is still worth doing before release. Retention had a one-off real-Postgres check but no committed integration test.
- The retention scan relies on the new index; apply that migration section to the database before enabling the job at scale.
- Report periods are UTC days. A workspace in another timezone will see boundaries shift by hours.
- The scripted e2e model checks wiring, not how a live model behaves. Savings from C-01 and C-02 and the repair loop's real-world hit rate were not measured against a live provider.
- Frontend `tsc` has 59 pre-existing errors in unrelated files.

## 17. Final assessment

The batch I did is coherent and tested: the privacy fix, the loop reliability fixes, the usage fairness system and the two read tools can ship together, and nothing in them weakens an existing approval or permission rule. I am not calling the agent "production ready" overall: the real-database and live-model checks above have not been done, and the write-tool roadmap is largely untouched. The sensible next step is to run the integration suite against a real Postgres, then build the write tools one at a time, starting with T-03 and T-08, which are the smallest.

## 18. Addendum (2026-12-22): Gemini is the only provider

Requested after this report was written. Sections 1 to 17 describe the branch as it was before this change.

- Removed the Mistral and Groq adapters, the fallback layer, the Groq config validator, `AGENT_PROVIDERS` and the Groq-only `x_groq` stream field.
- `GEMINI_API_KEY` and `GEMINI_MODEL` are now required. A deployment that relied on Groq or Mistral must set them before this is deployed. Leftover `AGENT_PROVIDERS`, `GROQ_*` and `MISTRAL_*` settings are ignored.
- There is no fallback: a Gemini outage, rate limit or timeout now reaches the user as an error.
- The D-5 data-terms risk matters more, since all chat data goes to one provider. Check the Gemini tier's terms before using real member data.
- Tests that drove the Groq adapter now drive Gemini, and the shared transport tests moved to `gemini-transport.test.js`. The Mistral and fallback tests were removed with their code. This also resolves the e2e setup note in section 12: the scripted model now answers the Gemini endpoint.
- Backend unit project after the change: 273 suites, 11,786 tests passed.

## 19. Addendum (2026-12-27): the new admin actions

Built T-03, T-04, T-05, T-07, T-08, T-09, T-10 and T-11 on `feat/agent-write-tools`.
This supersedes the "deferred write tools" lines in sections 1, 14 and 17.
All are Tier 3 approval cards on one shared path (see `PROPOSALS.md`).

**Not built: T-06 (expenses).** Container totals sum ledger entries without
filtering on `entry_type`. An admin-recorded expense against a member would show
as that member having paid. This needs a ledger decision before an assistant tool.

**Pre-existing bug fixed (`84b1575`).** Choosing a container by name for any write
tool returned 400 on a real database, because the container search rejects the
caller fields it was given. Unit tests replace the search, so they did not see it.

**Found, not fixed.** `addParticipantsFromGroup` (the existing HTTP route) filters
an embedded relation without an inner join, so by PostgREST rules removed members
are not excluded. Not reproduced by a test. The assistant tool does its own
filtering and is not affected.

**Choices you may want to change.** Announcements 3 a day and reminder batches 5
a day per workspace; a member is reminded at most once a day per container; at
most 50 people per group add or reminder.

**History note.** `c5bd997` leaves three pinned-count frontend tests failing; the
next commits (`1480a64` onwards) update them. History was not rewritten.

**Test results.** Backend unit 11,786 passed. Integration 437 passed and 5 failed, then one more concurrency test passed
(the same 5 as before this work). Frontend 249 passed; `tsc` shows the same 59
errors. Playwright 75 of 75 passed. The model is scripted throughout, so
how a live Gemini model picks these tools has not been tested.

## 20. Addendum (2026-12-28): follow-up items

Built U-05, B-04, V-7, X-01, P-01, P-02, P-03, P-04 and A-03 on `feat/agent-followups`.
This supersedes the lines above that list them as deferred. Per-item status,
commits, owner decisions and limitations are in `IMPLEMENTATION_PROGRESS.md`
section 2c. A-04, A-05 and T-06 are still not built.

**New server surface.** `POST /agent/proposals/:proposalId/check` (same auth,
scope and rate limit as the other card routes). It can only mark a card done when
it finds the record the action would have written; it never runs the action.

**Test results.**

| Check | Result |
|---|---|
| Backend unit project | 276 suites, 11,795 tests passed |
| Backend integration (local Postgres 16, PostgREST 12, Redis) | 456 passed, 5 failed |
| Frontend Vitest | 23 files, 252 tests passed |
| Frontend `vite build` | Succeeded |
| Frontend `tsc --noEmit` | 59 errors, the same count as before |

The 5 integration failures are in `agent-conversations.test.js` (3) and
`cycle-override-atomic.test.js` (2). The same 5 fail on an untouched
`feat/ai-agent` checkout in this environment.

**Not run:** Playwright, and anything against a live Gemini model. The model was
scripted, so how a real model uses the new tools and prompts is untested.

