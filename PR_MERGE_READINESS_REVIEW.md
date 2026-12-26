# PR Merge-Readiness Review

**PR:** https://github.com/Devpaul-01/Kith/pull/18
**Branch:** `feat/agent-improvements`
**Base:** `feat/ai-agent` (`1667f8d`), as instructed, not `main`
**Reviewed commit:** `f0e105240b8e685d6875985459514960684b9ae1` (29 commits, 143 files)
**Verdict:** **CHANGES REQUIRED** for the PR head. With the review commit on top: **APPROVED WITH CONDITIONS**.

## 1. Summary

The PR head should not merge as it is. Two defects break saved assistant conversations, which is the path the app's chat uses, and both passed the PR's 11,786 unit tests:

- A turn that hits the 16-call read limit is lost with an error.
- A write request the model had to retry makes the conversation permanently unusable.

A third defect can delete a conversation while a turn is running on it. All are fixed in the review commit, with tests that fail on the PR code and pass with the fix.

## 2. Original findings

IDs come from `audit/agent-improvement-review/`. Status is after the review commit.

| Finding ID | Status | Notes |
|---|---|---|
| B-01 log redaction | Fixed | Results and parameter values are no longer logged. |
| U-01 release on provider failure | Fixed | See observation 2. |
| A-01 argument repair | Fixed by review | Broke conversations on the PR head (issue 2). |
| A-02 wrap-up at limit | Fixed by review | Lost the turn on the PR head (issue 1). |
| D-7 single-match auto-select | Fixed | Notification path now checked over real HTTP. |
| F-01 remove `viewed_container_id` | Fixed | The field is rejected. |
| F-02, F-03 starter prompts | Fixed | Browser tested. |
| C-01 history compaction | Fixed | Token savings not measured against a live model. |
| C-02 shorter tool descriptions | Partially fixed | Admin tool size 30.9 KB against a 25 KB target, as the implementation report states. |
| U-02, U-04 member share, admission | Fixed | Checked against real Redis. |
| U-03 global ceiling | Fixed | Unit tests only (ioredis-mock). See observation 1. |
| F-04, D-9 usage view | Fixed | Browser test added. |
| T-01 `list_my_tasks` | Fixed | Checked against real Postgres. |
| T-02 contribution report | Fixed | Checked against real Postgres. |
| B-03 early duplicate check | Fixed | Unit tests. |
| B-02 retention purge | Fixed by review | Race on the PR head (issue 3). |
| Deferred: T-03 to T-11, A-03 to A-05, U-05, B-04, X-01, P-01 to P-04, V-7 | Unresolved (deferred by design) | Not claimed by the PR. |

Removing Groq and Mistral (Gemini only) is not an audit finding. It was added to the PR on request, and there is now no fallback provider.

## 3. Issues found

Line numbers refer to `f0e1052`. All five are fixed.

1. **High.** `backend/src/agent/services/read-loop.service.js:846`. The skipped calls were written into the saved turn, which may hold at most 16 call IDs. Every wrap-up caused by the tool limit therefore failed validation, and the user got `AGENT_CONVERSATION_UNAVAILABLE` instead of the answer. Unit tests only exercised the stateless path.
2. **High.** `read-loop.service.js:757`. A rejected write call was saved in history. Receipt loading expects every saved write call to have produced a card, so every later message in that conversation returned 503 "Please start a new conversation".
3. **Medium.** `backend/src/agent/services/retention.service.js:50`. The delete re-checked age but not the lease, and a new turn takes a lease without updating `last_message_at`. A conversation resumed between the scan and the delete was deleted with its messages.
4. **Low.** `backend/src/agent/services/usage.service.js:61`. New error code `AGENT_USAGE_UNAVAILABLE` had no frontend entry, so `npm run check:agent-contract` failed (it passes on the base).
5. **Low.** `frontend/src/constants/agent.ts:144`. With a monthly budget period, a reset several days away read "tomorrow at …".

Observations, not fixed and not blockers (from reading the code, not reproduced):

1. `budget.service.js:52`: a reservation settled after UTC midnight adjusts the new day's global counter. This only matters if a global ceiling is configured.
2. `chat-completions.provider.js:194`: cancelling or timing out before response headers refunds the hold, although the provider may have done the work.
3. The usage warnings say "today's allowance" even when the period is `month`.

## 4. Test coverage and results

Run on the PR head plus the review commit.

| Test category | Result | Notes |
|---|---|---|
| Unit | Passed | Backend 11,786 of 11,786; frontend 234 of 234. |
| Integration | **Failed (pre-existing)** | 418 of 423. The 5 failures also occur on the base (see below). |
| Rate limit | Passed | 3 of 3. |
| E2E | Passed | 73 of 73, desktop and phone. Real Postgres and Redis, `@supabase/lite` in place of Supabase, scripted model in place of Gemini. |
| Type check | **Failed (pre-existing)** | 59 frontend errors, identical to the base. |
| Lint | Not run | `eslint` could not run: the repo has no config. |
| Build | Passed | `vite build`. |
| Agent contract | Passed | Failed on the PR head (issue 4). |

The 5 integration failures:

- 3 in `agent-conversations.test.js`: the test reads `tenant.admin`, which the seed helper does not return.
- 2 in `cycle-override-atomic.test.js`: it uses `SAVEPOINT` outside a transaction and expects a Postgres role `anon`.

**Added:** `backend/tests/integration/routes/agent-turns.routes.test.js` (9 tests over real HTTP, Postgres and Redis, with only Gemini faked), one Playwright test for the admin usage panel, and one assertion for the reset label.

**Not verified:** behaviour of the live Gemini model, and a real Supabase/PostgREST deployment (the local run used PostgREST 12.0.2 and plain Postgres 16).

## 5. Corrections made

- Skipped and rejected tool calls are sent to the model but not saved.
- The retention delete re-checks the lease.
- Added the missing error copy and the dated reset label.
- Added the tests listed above.

## 6. Remaining blockers

For the PR head: issues 1 to 3, until the review commit is on `feat/agent-improvements`. After that, none in the code.

## 7. Final verdict

**CHANGES REQUIRED** (PR head `f0e1052`).

Once the review commit is applied it is safe to merge into `feat/ai-agent`, provided these are handled before deploying:

1. Set `GEMINI_API_KEY` and `GEMINI_MODEL`. Groq and Mistral settings are now ignored.
2. Run the new `CREATE INDEX IF NOT EXISTS idx_agent_conversations_last_message` statement on its own. The schema file as a whole cannot be re-run (true on the base too).
3. Retention is on by default: the first daily cleanup deletes conversations idle for more than 90 days. Set `AGENT_RETENTION_DAYS=0` to hold it.
4. Each member gets 50% of the workspace allowance, including the only member of a one-person workspace. Set `AGENT_MEMBER_SHARE` if that is not intended.

CI does not run for this PR: `.github/workflows/test.yml` only triggers on `main` and `develop`. Before `feat/ai-agent` goes to `main`, fix the 5 failing integration tests, or CI will fail there.
