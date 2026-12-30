# PR Merge-Readiness Review

**PR:** https://github.com/Devpaul-01/Kith/pull/27
**Branch:** `feat/voice-input-and-failure-log`
**Base:** `feat/ai-agent` (`06e26be`), as instructed
**Reviewed commit:** `e410f0e5b8c0c4373d688d45d23bad10978c0124` (5 commits)
**Review fixes:** branch `review/pr-27-fixes`, on top of the reviewed head
**Verdict:** **CHANGES REQUIRED** for `e410f0e`. With the review commits included it is **APPROVED WITH CONDITIONS** (section 7).

## 1. Summary

The head should not be merged as it stands. It fails the repo's frontend/backend contract check,
"Send again" erases whatever is typed in the composer, a recording can be silently thrown away, and
some "open it" links are missing or lead to a redirect. These and the smaller defects below are
fixed on the review branch, with tests. The review branch is a fast-forward of the PR branch.

No CI tests ran on this PR: `.github/workflows/test.yml` only triggers for `main` and `develop`.

## 2. Original findings

No audit or remediation report was supplied for this PR, so there are no finding IDs to check. It
was reviewed against its own description: voice input, failure log, message actions, card links.

## 3. Issues found (all fixed on the review branch)

Line numbers are from the reviewed commit.

| Severity | Where | What was wrong | Impact |
|---|---|---|---|
| Medium | `store/agentTurnStore.ts:330` | "Send again" cleared the composer. | Unsent typed (or transcribed) text is lost. |
| Medium | `hooks/useVoiceInput.ts:85` | A new chat getting its ID after the first reply counted as leaving it. | A recording or transcript in progress is silently dropped. |
| Medium | `lib/resourceLink.ts:33` | "View settings" pointed to `/app/settings`, which has no route. | The user is redirected away instead of seeing their profile. |
| Medium | `lib/resourceLink.ts:50` | Members who raised or annotated a dispute were linked to an admin-only page. | "View dispute" bounces them to the dashboard. |
| Medium | `lib/resourceLink.ts:15` | Milestone cards looked for a container ID; milestones have none. | The promised link never appears. |
| Medium | `constants/agent.ts` | Three new `AGENT_TRANSCRIPTION_*` codes were not added. | `npm run check:agent-contract` fails (it passes on the base). |
| Low | `components/assistant/MessageList.tsx:106` | "Send again" ignored a full conversation and the rate-limit cooldown. | It sends messages the composer itself would block. |
| Low | `components/assistant/Composer.tsx:29` | The recorder kept running when the conversation became full. | Microphone stays on with no visible control, up to 90 s. |
| Low | `hooks/useVoiceInput.ts:51,72` | A recorder that failed to start was not handled. | Microphone button stays disabled and the mic stays on. |
| Low | `agent/services/failure-log.service.js:15` | Expired, already-decided and out-of-order card answers were logged as failures. | Noise in a log meant to skip expected refusals. |
| Low | `agent/services/failure-log.service.js:24` | Quoted values over 200 characters were not redacted. | Long stored or model-supplied text could reach `agent_failures`. |

## 4. Test coverage and results

On the review branch.

| Test category | Result | Notes |
|---|---|---|
| Unit, backend | Passed | 11,819 of 11,819 |
| Unit, frontend | Passed | 270 of 270 |
| Integration | **3 failures, not from this PR** | 470 of 473. See below. |
| Rate limiting | Passed | 4 of 4 |
| E2E | Passed | 90 of 90 (desktop and phone). Local stand-in stack and scripted model. Run before the three-entry constants addition. |
| Type check | **59 errors, not from this PR** | Same per-file counts as the base. |
| Lint | Not run | The repo has no ESLint configuration. |
| Build | Passed | `vite build` |
| Agent contract | Passed | Failed on the reviewed head. |
| Migration | Passed | The new section runs twice on the base schema; only `service_role` can read or write, RLS on. |

The three integration failures also occur on `feat/ai-agent`:

- `reviewed cycle override transaction boundaries › rejects invalid argument combinations`: fails every time.
- Two `cycle_lifecycle` carry-forward tests: intermittent.

**Tests added**

- Frontend: send again, voice input lifecycle and card links. 10 of them failed before the fixes.
- Backend: card and chat failures written to the real table, retention purge, upload size limit, voice rate limit, redaction and skipped refusals.
- E2E (10, the PR had none for these features): copy, edit and send again; recording to editable text; upload failure and retry; denied microphone; card links; phone layout. Four of them fail on the reviewed head.

The E2E model stand-in now also answers transcription requests with a fixed sentence.

## 5. Corrections made

Eight commits on `review/pr-27-fixes`: five fixes and three test commits. This report is committed after them.

## 6. Remaining blockers

None on the review branch. Not verified here:

- Transcription has never run against the real Gemini API. The browser tests stop at a stand-in.
- Recording was tested with Chromium's fake microphone only, not on a real phone or in Safari.
- Nothing was run against a real Supabase project.

## 7. Final verdict

**CHANGES REQUIRED** for `e410f0e`.

With the review commits in the PR branch: **APPROVED WITH CONDITIONS**. It is safe to merge into
`feat/ai-agent` provided that:

1. The `AGENT FAILURES` section at the end of `migrations/001_schema.sql` is run before the code is
   deployed. Without the table, failures are not recorded and the daily cleanup job fails.
2. One real recording is transcribed after deploying, ideally on an iPhone as well as Android.
