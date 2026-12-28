# PR Merge-Readiness Review

**PR:** https://github.com/Devpaul-01/Kith/pull/24
**Branch:** `feat/agent-followups`
**Base:** `feat/ai-agent` (`988ef97`), as instructed
**Reviewed commit:** `ab809dd677828e83889000420c65e7cdfa708927` (12 commits, 51 files)
**Review fixes:** branch `review/pr-24-fixes`, one commit on top of the reviewed head
**Verdict:** **CHANGES REQUIRED** for `ab809dd`. With the review commit included it is **safe to merge into `feat/ai-agent`**.

## 1. Summary

The head is not safe to merge as it stands. Once a bulk payment card is in a conversation, that
conversation cannot be reloaded (503). The PR's tests did not reload one. This and three smaller
defects are fixed on the review branch, with tests. Bring that commit into the PR
branch (it is a fast-forward) before merging.

## 2. Original findings

From `audit/agent-improvement-review/`; only the items this PR claims. Status is after the review fixes.

| Finding ID | Status | Notes |
|---|---|---|
| U-05 usage during Redis outage | Fixed by review | Per-minute ceiling was not enforced (issue 4). Counters are per server and reset on restart, as the PR states. |
| B-04 unclear outcomes | Fixed | Covers the tools listed in the progress file; others still ask the user to check. Race fixed (issue 3). |
| V-7 damaged history | Fixed | The model loses the damaged context, by decision. |
| X-01 selection plumbing | Partially fixed | Schemas and loading are in one place. Per-selection checks in the tool loop are not, as the PR states. |
| P-01 needs attention | Fixed | Now also tested against the real schema. Recurring cycles are not counted, as stated. |
| P-02 drafting | Unverified | Prompt text only. Draft quality needs a live model. |
| P-03 next steps | Partially fixed | Buttons start a message; they do not preselect the new record as the audit proposed. |
| P-04 batch confirm | Fixed by review | Issues 1 and 2. |
| A-03 parallel reads | Fixed | Had no test; one added. |

## 3. Issues found

Line numbers refer to `ab809dd`. All four are fixed.

1. **High.** `backend/src/agent/validators/action.validator.js` (`same`). Saved cards are checked by
   comparing `JSON.stringify` output, but the `jsonb` column reorders object keys. A conversation holding
   a `confirm_pending_payments` card failed to load, both before and after approval. The comparison line
   predates this PR: an announcement card fails the same way on `feat/ai-agent` today (reproduced).
   The one-line fix covers both.
2. **Medium.** `frontend/src/components/assistant/proposal/ProposalChanges.tsx`. The pending bulk card
   showed the count, total and first payment; the rest were behind "Show more". The PR says the card
   lists every payment, and this approves money in bulk. It now lists all of them.
3. **Low.** `backend/src/agent/services/proposal.service.js` (`reconcileExecuting`). Two outcome checks
   at once gave one of them a 409 although the record had been saved.
4. **Low.** `backend/src/agent/services/budget.service.js` (`reserveLocally`). The backup counter
   ignored `AGENT_GLOBAL_TOKEN_LIMIT_PER_MINUTE`, so a Redis outage lifted that ceiling.

Not changed (from reading the code, not reproduced): while a card stays unclear, each poll now sends
a status request and a check, both counted against the 60-per-minute card limit.

## 4. Test coverage and results

All on the reviewed head plus the review fixes, except where noted.

| Test category | Result | Notes |
|---|---|---|
| Unit (backend) | Passed | 277 suites, 11,798 tests. |
| Unit (frontend) | Passed | 253 tests. |
| Integration | **Failed (4 of 466, also fail on the base)** | 462 passed. See below. |
| Rate limit | Passed | 3 tests. |
| E2E | Passed, one on rerun | 80 tests: 79 passed; one `containers.spec.ts` test timed out and its file then passed 7 of 7. |
| Type check | **Failed (pre-existing)** | 59 `tsc` errors, the same count as the base. |
| Lint | Not run | The repository has no ESLint configuration, so `npm run lint` cannot start. |
| Build | Passed | Frontend `vite build`. The backend has no build step. |
| Agent contract check | Passed | |

**Update after the review.** `review/pr-24-fixes` was fast-forwarded into `feat/ai-agent`. The 4
failures were then resolved on `fix/integration-tests`; all 467 integration tests pass there, three runs
in a row, and the 11,798 unit tests pass.

- `cycle-override-atomic`: the test used `SAVEPOINT` outside a transaction.
- `dispute-resolution-atomic`: caused by the reviewer's test database, which had lost the default
  permission on the `public` schema. No code change. The earlier "fails on a plain local Postgres"
  explanation was wrong.
- `cycle_lifecycle` (2): a real defect, older than PR #24. Overdue cycles were closed in no set order, so
  closing a later one first silently dropped the unpaid balance. They are now closed oldest first.

Test environment: local Postgres 16, PostgREST 12 and Redis. E2E used `@supabase/lite` as in
`docs/e2e-local-setup.md` and a scripted model. Nothing was run against a live Gemini model.

Tests added: 5 Playwright journeys (`assistant.followups.spec.ts`), real-database tests for the
attention list and card reload, and tests for each of the four defects and for parallel reads.
Three tests in `agent-conversations.test.js` had a broken setup and now run.

## 5. Corrections made

The four fixes above, the added tests, two rules in the E2E scripted model, the repaired test setup,
and this report (it replaces the PR #18 review at this path, which stays in git history).

## 6. Remaining blockers

None. The review commit is in `feat/ai-agent`.

Worth doing before release, not blocking this merge: try drafting and bulk confirmation with a live
model and a real admin, as the PR itself suggests.

## 7. Final verdict

**CHANGES REQUIRED** was the verdict on `ab809dd`. The required commit (`06e26be`) has since been
merged into `feat/ai-agent` with it.
