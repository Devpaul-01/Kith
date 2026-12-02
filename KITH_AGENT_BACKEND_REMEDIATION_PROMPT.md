# Kith Agent — Backend Remediation Prompt

This is a self-contained task for a coding agent working on `backend/` of the Kith repository, branch `feat/ai-agent-chat-backend` (head `f377c87` or later). Neither issue blocks the frontend in `KITH_AGENT_FRONTEND_ARCHITECTURE_SPEC.md`. Both make the assistant behave more predictably.

Conventions to follow:

- **Stack:** Express (CommonJS), Zod v3 and Jest.
- **Error classes:** use `AppError(message, status, code)` from `src/utils/errors.js`.
- **Tests:** add tests under `tests/unit/agent/` and run `npx jest --selectProjects unit`. All suites must stay green; there are 5,944 tests at `fe13c75`.
- **Docs:** keep `src/agent/README.md` accurate for any behaviour change.

---

## Issue B-1: model-caused tool errors look like user errors

### Problem

In `src/agent/services/read-loop.service.js` (`runReadTurnWithHistory`, the tool-call validation block around lines 531–553), three cases surface to the client as errors that look like they are about the user:

| Model behaviour | What is thrown | What the client receives |
| --- | --- | --- |
| Tool arguments that are not valid JSON (`JSON.parse(call.arguments)`) | `ValidationError` | `VALIDATION_FAILED` (400) |
| A tool name that was not offered (`allowedNames.has(call.name)` fails) | `ForbiddenError` | `FORBIDDEN` (403), which reads as "you don't have permission" |
| Arguments that fail `definition.parameterSchema.parse(...)` | `ZodError` | In-stream `INTERNAL_ERROR`. For non-streaming requests, the error middleware returns 400 `VALIDATION_FAILED` with Zod `details` describing the model's arguments. |

### Required behaviour

Map all three to one agent-specific error:

```
new AppError('The assistant produced an invalid request. Please try again.', 502, 'AGENT_INVALID_TOOL_CALL')
```

- Log a warning with `requestId`, the tool name and the Zod issue paths only. Do not log argument values.
- Never include Zod `details` in the response.
- Keep the existing behaviour for genuine authorization failures inside tool handlers. Those come from domain services, not from the model's call shape.
- Do **not** feed the error back to the model for another try in this change. That alters the step accounting and needs its own design.

### Tests

For each of the three cases, write a test that drives a streaming conversation turn with a mocked provider. Assert:

- An `error` event with `code: 'AGENT_INVALID_TOOL_CALL'`.
- No `details` in the payload.
- No argument text in the logger calls.
- The lease is released, and the conversation turn is not saved.

Add one non-streaming test asserting a 502 JSON response without `details`.

Also update the frontend spec's error table (section 15.2) to list `AGENT_INVALID_TOOL_CALL`.

---

## Issue B-2: replaying a saved selection turn can fail

### Problem

`src/agent/services/chat.service.js` `runChatTurn` resolves every `selected_*` field against the database (the `*Selection` constants, around lines 57–86) **before** `runConversationTurn` (around line 153) asks `agent_conversation_acquire` whether this `client_turn_id` was already saved.

If a client retries a selection turn that was in fact saved, and the selected record has since changed, the retry fails with a 404, 403, 409 or 422 instead of replaying the saved reply. The record may have changed because, for example, the approval card from that turn was executed and the task is now completed.

### Required behaviour

A request with `conversation_id` and `client_turn_id` that matches a saved turn must replay that turn, even if its selection would no longer resolve. Suggested approach:

1. In `runChatTurn`, when `conversation_id !== undefined` and `client_turn_id` is present, defer selection resolution until after the acquire.
2. Let `runConversationTurn` call a `resolveSelections()` callback only in the `ready` state. On `replay`, skip it.
3. Leave the budget alone. It is reserved by the Groq provider before each model call, and a replay makes no model call, so a replay never consumes budget. Add an assertion that keeps it that way.
4. Preserve the existing pre-stream JSON errors for selection failures on new turns. Today these arrive before `turn_started`, so the frontend shows them as a plain error. If deferring moves them in-stream, update the README "Streaming chat" section, and section 10.1 of the frontend spec, to say that selection errors on conversation turns arrive as `error` events.

### Tests

- Save a selection turn, then make the selected target ineligible (mock the domain service to throw `AGENT_PROPOSAL_STALE`), then retry with the same `client_turn_id`. Assert `turn_started { replayed: true }` and `done` with the saved reply, and that the resolver was not called.
- A new selection turn with an ineligible target still fails with the same code as before.
- Same `client_turn_id` with a different message still returns `AGENT_TURN_CONFLICT`.

---

## Out of scope (do not change)

- Disconnect-cancels-turn semantics.
- The lease duration (10 minutes) and turn caps.
- Step-label wording. The frontend renders `label` verbatim.
- The `done` payload shape. The frontend depends on `conversation_id`, `turn_id`, `text`, and at most one of `proposal` or `selection_request`.
