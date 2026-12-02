# Kith Assistant — Frontend Architecture and Implementation Specification

| | |
| --- | --- |
| Feature | Kith Assistant: a standalone agentic chat page |
| Backend branch | `feat/ai-agent-chat-backend` (built on `feat/ai-agent`), commits `fe13c75` and `f377c87`, pushed to `origin` |
| Frontend | `frontend/` (React 18, Vite, TypeScript, Tailwind, TanStack Query, Zustand) |
| Status | Specification only. No frontend code has been written. |
| Audience | The engineer or coding agent that builds the feature |

Every statement in this document is labelled where it matters:

- **Implemented**: exists in the backend today and is covered by tests.
- **Proposed**: a frontend design decision made in this document.
- **Missing**: not available; listed in section 20 with its impact.

Paths are relative to the repository root.

---

## 1. Executive summary

Kith Assistant is a chat page at `/app/assistant` where any workspace member asks questions about their workspace and requests changes in plain language. The assistant reads workspace data through server-side tools and, for any change, produces an **approval card** that the member must approve before anything is written. Sensitive (Tier 4) changes need a second, typed confirmation.

The backend is ready for this frontend. The work on `feat/ai-agent-chat-backend` added what a polished chat needs and what the original branch lacked:

- **Durable conversations** in Postgres, with list, load (paged), rename and delete endpoints.
- **Idempotent sends**: a `client_turn_id` per send makes retries safe; a saved turn is replayed rather than re-run or re-charged.
- **Safe progress events**: `turn_started`, `step` (fixed server-written labels such as "Looking up tasks") and a 15-second `ping` heartbeat, alongside `text_delta`, `text_reset`, `done` and `error`.
- **Live card status** embedded in loaded history, plus a status endpoint for polling.

The frontend design in this document:

- Adds one route, one sidebar item ("Assistant") and no other entry points. It never sends `viewed_container_id`.
- Streams replies with `fetch` and a small SSE parser (the endpoint is a POST, so browser `EventSource` cannot be used).
- Keeps server data in TanStack Query, in line with the rest of the app. The single in-flight turn lives in a small Zustand store, so it survives switching conversations.
- Shows real agent activity as a compact step line (only the steps the server reports), renders replies as restricted Markdown, and makes the approval card the one visually distinctive element of the page.

Two frontend prerequisites must land first (section 20.2):

- **Token refresh is broken today.** The axios interceptor posts a refresh token that no longer exists on the client, so any 401 logs the user out.
- **Logging and logout:** the API client logs request and response bodies to the console, and logout does not clear the query cache.

Two small backend gaps remain open and do not block the frontend. They are written up in `KITH_AGENT_BACKEND_REMEDIATION_PROMPT.md`.

---

## 2. Product scope and non-goals

### 2.1 In scope

| Capability | Backend support |
| --- | --- |
| Dedicated page `/app/assistant` and `/app/assistant/:conversationId`, visible to all active members | Implemented (routes need membership, not admin) |
| Sidebar item "Assistant" | Proposed (frontend only) |
| Start a conversation by typing; follow-up turns in the same conversation | Implemented |
| Streamed replies with progress steps, stop button, retry | Implemented |
| Conversation history: list, open, load older messages, rename, delete | Implemented |
| Choosing between candidates when a request is ambiguous ("Choose the one you mean.") | Implemented |
| Approval cards: approve, reject, Tier 4 typed confirmation, live outcome | Implemented |
| Starter prompts on the empty state | Proposed (static text, no context) |

### 2.2 Non-goals (explicitly excluded)

These are out of scope even where the backend could support them:

- Any AI button, shortcut, widget or floating launcher on container, ledger, task, member, dispute, notification or settings pages.
- Opening the assistant with the current page, container or record pre-selected.
- Sending `viewed_container_id`. The backend accepts it (`backend/src/agent/validators/read-turn.validator.js`, `chatInputSchema`); the frontend must never set it. A unit test should assert it is absent from every request (section 17).
- Sending page-driven `selected_*` fields. The frontend sends a `selected_*` field **only** when the user taps a candidate in a selection card that the server returned in this chat (section 13.6).
- The stateless JSON chat path (a request without `conversation_id`). The page always uses conversations.
- Editing or regenerating earlier messages, branching, sharing, exporting or searching conversations. None of these is supported by the backend.
- Voice input, file attachments, images.

### 2.3 Future possibilities (documented only)

- Contextual entry points on other pages, using `viewed_container_id` and page-driven selections.
- Conversation search (needs a backend endpoint).
- Persisting a stopped turn's user message on the server (section 19).

---

## 3. Existing frontend architecture analysis

### 3.1 Stack

Source: `frontend/package.json`.

- React 18 and TypeScript, built with Vite 5.
- Tailwind 3.4 for styling.
- TanStack Query 5 for server state and Zustand 4 for client state.
- axios for HTTP and react-router-dom 6 for routing.
- Radix primitives for dialog, dropdown, select, tabs and tooltip.
- react-hook-form with zod for forms, lucide-react for icons, react-hot-toast for toasts, date-fns for dates.
- Tests: Vitest with jsdom and Testing Library (`vitest.config.ts`, `tests/setup.ts`); Playwright for end-to-end (`playwright.config.ts`, `e2e/`).

No Markdown library and no SSE client are installed.

### 3.2 Layout and navigation

- **Router:** `src/router/index.tsx` uses `createBrowserRouter`. Pages are lazy-loaded through the `S()` Suspense wrapper.
- **Guard chain:** `ProtectedRoute` → `ProfileGuard` → `WorkspaceGuard` → `AppLayout`. Admin-only pages sit under `AdminRoute`. The assistant belongs under `AppLayout` and **outside** `AdminRoute`.
- **Layout:** `src/components/layout/AppLayout.tsx`:
  - The shell is `flex h-screen overflow-hidden`.
  - `Sidebar` is `w-64`, static on `lg+` and a slide-in drawer below that.
  - `Header` is `h-16`.
  - `main` is `flex-1 overflow-y-auto`. It renders `NotificationDrawer` and a `Toaster` (top-right).
- **Sidebar:** `src/components/layout/Sidebar.tsx` builds `links` from `{ to, label, Icon }` and filters admin items with `useIsAdmin()`. Active styling is `bg-primary-light text-primary`, `rounded-xl`, `text-sm font-medium`.
- **Route constants:** `src/router/routes.ts` holds them, but the file is out of date relative to `index.tsx` (for example, it has no `/app/activities`). Add the new constant but treat `index.tsx` as the source of truth.

### 3.3 Design system

- **Tokens** (`tailwind.config.js`):
  - `primary #2563EB` (hover `#1D4ED8`, light `#DBEAFE`)
  - `text.primary #0F172A`, `text.secondary #475569`
  - `border #E2E8F0`
  - `surface.page #F8FAFC`, `surface.card #FFFFFF`
  - `success #22C55E`, `warning #F59E0B`, `danger #EF4444`, `accent #7C3AED`
- **Font:** Plus Jakarta Sans (`src/index.css`).
- **Shadows:** `card`, `card-hover`, `dropdown`.
- **Components** (`src/components/ui/`): `Button`, `Card`, `Badge`, `Avatar`, `Modal` (Radix dialog), `Input`, `Textarea`, `Select`, `Checkbox`, `Tabs`, `Spinner`, `Skeleton`, `EmptyState`, `ErrorState`, `Pagination`, `ProgressBar`, `CurrencyAmount`. There is no shared Tooltip component; `@radix-ui/react-tooltip` is installed but unwrapped. The assistant reuses `Button`, `Modal`, `Skeleton`, `EmptyState`, `ErrorState`, `Spinner` and `CurrencyAmount`.
- **Conventions:**
  - Rounded `xl`/`2xl` corners.
  - White surfaces on a slate page background, with slate secondary text.
  - Icons sized 18–20 via lucide.
  - Toasts via `src/lib/toast.ts` (`showToast.success/error`).
  - The `cn()` helper in `src/utils/cn.ts`.

### 3.4 Server state and API client

- **API client:** `src/lib/axios.ts` exports `api`.
  - `baseURL` is `VITE_API_BASE_URL`, with `withCredentials: true` and a 30-second timeout.
  - The request interceptor adds `Authorization: Bearer <access_token>` from `useAuthStore`.
  - The response interceptor unwraps `{ data }` into `{ ...data, meta }`. That suits object responses, which every agent endpoint returns.
- **Services:** `src/services/*.service.ts` are plain objects of functions that return `r.data` (for example, `task.service.ts`).
- **Query keys:** `src/constants/queryKeys.ts` (`KEYS`) are mostly prefixed `['workspaces', workspaceId, ...]`.
- **Query client:** `src/lib/queryClient.ts` sets `staleTime` to 60 seconds, does not retry on 401/403/404, and refetches on window focus.
- **Error parsing:** `src/utils/errors.ts` `parseApiError` maps the backend envelope `{ error: { code, message, details } }` to `ApiError { status, code, message, field, data }`.

### 3.5 Session, workspace and role

- **Auth store:** `src/store/authStore.ts` persists only `session.access_token` and `expires_in`. Per the backend (`backend/src/controllers/auth.controller.js`, `refreshToken`), the refresh token lives in an httpOnly cookie scoped to path `/v1/auth/refresh`.
- **Workspace store:** `src/store/workspaceStore.ts` persists `activeWorkspaceId`. `WorkspaceGuard` loads `workspace` and `member` (with `role`). `useWorkspace()` returns `{ workspaceId, workspace, member }` and `useIsAdmin()` returns a boolean.
- **Switching workspaces:** `WorkspaceSwitcher` calls `setActive(id)` and navigates to `/app/dashboard`.

### 3.6 Existing defects that affect this feature

These are frontend issues found during this investigation. The two in section 20.2 must be fixed first.

| # | Defect | Where | Effect on the assistant |
| --- | --- | --- | --- |
| F1 | The 401 handler reads `session.refresh_token`, which the store no longer has. It throws, clears auth and redirects to `/login?reason=session_expired`. | `src/lib/axios.ts` response interceptor; `src/store/authStore.ts` | Any expired access token logs the user out mid-conversation. The streaming client also needs a working refresh. |
| F2 | `authStore.refreshAccessToken()` calls `fetch('/v1/auth/refresh')` with a relative URL. That misses the API when `VITE_API_BASE_URL` is a different origin. | `src/store/authStore.ts` | Cannot be reused as-is for refresh. |
| F3 | The axios interceptors `console.log` request bodies and full response bodies. | `src/lib/axios.ts` | Chat messages and conversation history would be printed to the console. |
| F4 | Logout clears the auth and workspace stores but not the TanStack Query cache. | `src/components/layout/Header.tsx` `logoutMutation` | Conversation history could remain in memory for the next user of the tab. |
| F5 | `AppLayout` uses `h-screen`. On mobile Safari that is taller than the visible area when the toolbar shows. | `src/components/layout/AppLayout.tsx` | The composer can sit under the browser chrome. |

### 3.7 Loading, error, empty and accessibility conventions

- **Pages:** they render `Skeleton` while loading, `ErrorState` on failure and `EmptyState` when there is no data. Mutations show toasts.
- **Accessibility:** Radix gives dialogs focus trapping and Escape handling. Icon buttons use `title` and lack `aria-label` in places (for example, `Header.tsx`). The assistant must use `aria-label` on every icon-only button and must not copy the `title`-only pattern.

---

## 4. Existing agentic backend analysis

### 4.1 Request path

```
POST /v1/workspaces/:workspaceId/agent/chat
  workspace router: requireAuth → loadDbUser → requireMembership
  backend/src/agent/routes/chat.routes.js          agentLimiter (20/min per user)
  backend/src/agent/controllers/chat.controller.js chat()
      SSE when Accept: text/event-stream; serialized frame queue; ping heartbeat
  backend/src/agent/services/chat.service.js       runChatTurn()
      validates body (chatInputSchema), resolves selected_* targets,
      builds the provider with the workspace token budget (reserved per model call)
  backend/src/agent/services/conversation.service.js runConversationTurn()
      acquire lease (replay | busy | full | missing | ready) → run turn → commit → release
  backend/src/agent/services/read-loop.service.js  runReadTurnWithHistory()
      bootstrap get_my_context, then up to 8 model calls / 16 tool calls
      reads, select_target, at most one proposal per turn; emits step/text events
  backend/src/agent/providers/groq.provider.js     streaming chat completions
  backend/src/agent/services/conversation-store.js agent_conversation_* RPCs (Postgres)
```

### 4.2 Components

| Area | Files | Notes |
| --- | --- | --- |
| Routes | `backend/src/agent/routes/chat.routes.js` | `POST /chat`; proposals `GET /:id`, `POST /:id/approve`, `/reject` and `/confirm`; conversations `GET`, `GET /:id`, `PATCH /:id` and `DELETE /:id`. |
| Rate limits | `backend/src/middleware/rateLimiter.js` | `agentLimiter` 20/min, `agentActionLimiter` 60/min, `agentHistoryLimiter` 120/min, all per user. |
| Orchestration | `chat.service.js`, `read-loop.service.js` | The model never sees IDs it can act on. Writes only become proposals. |
| Tools | `backend/src/agent/services/tool-registry.service.js`, `*-tools.service.js` | Tier 0/1 reads run immediately and are role-filtered. |
| Target resolution | `backend/src/agent/services/target-resolution.service.js`, `validators/target-resolution.validator.js` | The `select_target` tool. Returns a server-built `selection_request` when the user must choose. |
| Proposals | `backend/src/agent/services/proposal.service.js`, `proposal-registry.service.js`, `*-proposal.service.js` | 17 proposal tools at Tiers 2–4. Records are in Redis: 15-minute approval window, 7-day retention. |
| Conversations | `conversation.service.js`, `conversation-store.js`, `conversation-history.service.js`, `controllers/conversation.controller.js` | Postgres tables `agent_conversations` and `agent_messages`, with `agent_conversation_*` functions in `migrations/001_schema.sql`. |
| Progress labels | `backend/src/agent/services/step-labels.js` | A fixed label per tool. Arguments and results are never sent. |
| Budget | `backend/src/agent/services/budget.service.js` | 2,000,000 tokens per workspace per day by default (`AGENT_WORKSPACE_TOKEN_LIMIT`). |
| Docs | `backend/src/agent/README.md`, `backend/src/agent/PROPOSALS.md` | Kept in line with the code in commits `fe13c75` and `f377c87`. |

### 4.3 Message model

The backend keeps two histories per conversation (README "Storage"):

- **Display messages** (`agent_messages`) are what the frontend sees:
  - The user's text, plus `selection: { field, title, subtitle }` when they chose a candidate.
  - Assistant text, plus at most one card: `proposal` or `selection_request`.
- **Model history** (`agent_conversations.model_history`) is the provider transcript, including tool calls and results. It never leaves the API. Only the last 12 turns are replayed to the model, within 192 KiB. A role change resets it while keeping display messages.

### 4.4 Tools and tiers as the UI sees them

| Tier | What happens | UI |
| --- | --- | --- |
| 0/1 reads | Run during the turn. | `step` events labelled by `step-labels.js` (`kind: "read"`). |
| `select_target` | Finds the record the user means. | A `step` with `kind: "target"` ("Finding the item you mean"). It may end the turn with `selection_request`. |
| Tier 2 | The proposal card ends the turn. Approval executes it. | Approval card |
| Tier 3 (admin) | Same as Tier 2, with full before/after details. | Approval card with an admin marker |
| Tier 4 | Approval returns a token. Typed `confirm` executes. | Approval card plus typed confirmation |

The proposal card schemas start at line 506 of `backend/src/agent/validators/proposal.validator.js`:

- **Tier 2:** `mark_notification_read`, `mark_all_notifications_read`, `update_my_profile`, `delete_contact`, `update_task`, `add_dispute_note`, `create_ledger_entry`.
- **Tier 3:** `admin_confirm_task`, `create_task`, `archive_container`, `reassign_task`, `add_participants`, `confirm_ledger_entry`, `create_container`, `create_member`.
- **Tier 4:** `raise_dispute`, `resolve_dispute`.

### 4.5 Authorization

- **Context:** the server builds every turn's context from middleware (`req.user`, `req.member`, `req.workspace`). The body cannot carry history, role, tools or identity, and strict schemas reject unknown fields.
- **Isolation:** conversations are private to the member who started them. Another member's ID returns the same 404 as an unknown ID. Proposal records are bound to user, member, workspace and role.

---

## 5. Complete agent execution workflow

### 5.1 One conversation turn (streaming)

Steps 1 and 2 happen in the frontend; the rest in the backend.

1. **Frontend:** generates `client_turn_id = crypto.randomUUID()` and sends:

   ```
   POST /v1/workspaces/:w/agent/chat
   Accept: text/event-stream
   Authorization: Bearer …
   { "message": "…", "conversation_id": null | "<id>", "client_turn_id": "<uuid>", ["selected_x": …] }
   ```

2. **Middleware:** checks auth and membership, then applies `agentLimiter`. A 429 `RATE_LIMITED` is plain JSON with a `Retry-After` header.
3. **`runChatTurn`:**
   - Validates the body. A 400 `VALIDATION_FAILED` is JSON.
   - Resolves any `selected_*` field against the database. Failures are JSON (`NOT_FOUND`, `FORBIDDEN`, `BUSINESS_RULE_VIOLATION`, `AGENT_PROPOSAL_STALE` or `AGENT_SELECTION_UNAVAILABLE`).
   - Builds the provider. The workspace token budget is reserved before **each model call**, so budget errors on conversation turns arrive in-stream, after `turn_started`.
4. **`runConversationTurn` → `agent_conversation_acquire`:**
   - `replay`: the same `client_turn_id` was already saved. Emits `turn_started { replayed: true }` and then `done` with the saved reply. No model call is made.
   - `turn_conflict`: the same `client_turn_id` came with a different message or conversation. Error `AGENT_TURN_CONFLICT`.
   - `missing`: error `AGENT_CONVERSATION_NOT_FOUND`.
   - `busy`: another turn holds the 10-minute lease. Error `AGENT_CONVERSATION_BUSY`.
   - `full`: 300 turns are saved. Error `AGENT_CONVERSATION_FULL`.
   - `ready`: the server emits **`turn_started { conversation_id, turn_id, client_turn_id, replayed: false }`**. The stream is now open, so later failures arrive as `error` events with HTTP status 200.
5. **`runReadTurnWithHistory`:**
   - Runs the bootstrap `get_my_context` read. This step is not announced.
   - Each model call streams `text_delta { delta, modelCall }`.
   - If the completed call requested tools, the server sends `text_reset { modelCall }` (discard that call's draft) and runs each tool inside a `step` (`started` → `completed` or `failed`).
   - `select_target` may bind a target, after which the write tool is offered, or it may end the turn with a `selection_request`.
   - A proposal tool runs alone. The server stores the card and ends the turn.
6. **Commit:** `agent_conversation_commit` saves both display messages and the new model history in one transaction, only while the lease is held. If the lease is lost: error `AGENT_CONVERSATION_CONFLICT`.
7. **Server:** emits **`done { data: { text, modelCalls, toolCalls, conversation_id, turn_id, proposal? | selection_request?, replayed? } }`** and ends the stream.
8. **Disconnect at any point:** aborts the upstream model call and releases the lease. The turn is not saved, unless the commit had already been submitted.

### 5.2 Choosing a candidate

1. The reply ends with `selection_request` and the fixed text "Choose the one you mean."
2. The user taps a candidate.
3. The frontend sends the next turn in the same conversation with `{ [selected_field]: candidate.selection }` and a short message.
4. The server re-validates the selection and labels the user's display message with the candidate's `title`/`subtitle`, taken from its own stored `selection_request`, never from client text.
5. The model then proposes the write, which produces an approval card.

Only the latest assistant message's `selection_request` can be answered.

### 5.3 Approval

```
POST /agent/proposals/:id/approve   {}   → Tier 2/3: { proposal_id, status: "executed", result }
                                         → Tier 4:   { proposal_id, status: "awaiting_confirmation", confirmation_token, expires_at }
POST /agent/proposals/:id/confirm   { confirmation: "confirm", confirmation_token }   (Tier 4 only)
POST /agent/proposals/:id/reject    {}   → { proposal_id, status: "rejected" }
GET  /agent/proposals/:id                → status record (11 statuses, section 10.5)
```

Approval never calls the model and never adds a conversation turn. The next chat turn picks up the outcome through server-side receipts.

### 5.4 Sequence

```
User        Frontend                         Backend                       Groq
 │ type+Enter  │                                │                            │
 │────────────▶│ POST /chat (SSE)               │                            │
 │             │───────────────────────────────▶│ auth, limit, budget        │
 │             │                                │ acquire lease              │
 │             │◀── turn_started ───────────────│                            │
 │             │                                │ get_my_context (silent)    │
 │             │                                │──────── model call 1 ─────▶│
 │             │◀── text_delta… / text_reset ───│◀──────── tool calls ───────│
 │             │◀── step started ───────────────│ run read                   │
 │             │◀── step completed ─────────────│                            │
 │             │                                │──────── model call 2 ─────▶│
 │             │◀── text_delta… ────────────────│◀──────── text ─────────────│
 │             │                                │ commit (Postgres)          │
 │             │◀── done ───────────────────────│                            │
 │ sees reply  │                                │                            │
 │ Approve     │ POST /proposals/:id/approve    │ execute, audit             │
```

---

## 6. Backend readiness assessment

**Conclusion: the backend is ready for frontend integration.** Every capability the design relies on is implemented and covered by tests:

- 5,944 unit tests pass across 143 suites.
- The conversation SQL was run against a real Postgres through the actual store and services.

The remaining gaps do not block the frontend.

### 6.1 Fully implemented

| Capability | Evidence |
| --- | --- |
| Streaming over POST, with in-order frames and a heartbeat | `backend/src/agent/controllers/chat.controller.js` (serialized `emit` queue, `heartbeatInterval()`); `tests/unit/agent/chat-stream.test.js` |
| Durable conversations, turn lease, idempotent replay | `conversation.service.js`, `conversation-store.js`, `migrations/001_schema.sql` (`agent_conversation_acquire/commit/release`); `tests/unit/agent/conversation.test.js` |
| History list, get, rename and delete, with keyset pagination | `conversation-history.service.js`, `controllers/conversation.controller.js`; `tests/unit/agent/conversation-routes.test.js` (26 tests) |
| Step events with safe labels | `read-loop.service.js` `step()`; `step-labels.js` |
| Selection cards preserved in conversation replies (bug fixed) | `validators/conversation.validator.js` `conversationReplySchema.selection_request`; regression test in `tests/unit/agent/target-resolution-loop.test.js` |
| Approval, rejection, Tier 4 confirmation and status | `proposal.service.js` `decideProposal`, `confirmProposal`, `getProposalStatus`; the proposal route suites |
| Current card status embedded in history | `conversation-history.service.js` `getConversation` with `getProposalStatuses` |
| Browser-readable `Retry-After` and `X-Request-Id` | `backend/src/app.js` CORS `exposedHeaders` |

### 6.2 Partially implemented or unverified

| Item | Detail | Blocks frontend? |
| --- | --- | --- |
| Database integration test | `backend/tests/integration/database/agent-conversations.test.js` needs the Docker Postgres/PostgREST stack and has not been run. The same SQL was verified with a direct Postgres harness. | No |
| Deployment migration | Existing databases must run the "AGENT CONVERSATIONS" section of `migrations/001_schema.sql`. Until then, every conversation call returns 503 `AGENT_CONVERSATION_UNAVAILABLE`. | Yes, for any environment where it has not been run |
| Live Groq streaming and proxy buffering | Covered only by unit tests with mocked transports (README "Streaming chat"). Deployed proxies must not buffer, and must have idle timeouts above 15 seconds. | No, but verify on staging |

### 6.3 Open issues (see section 20 and the remediation prompt)

| ID | Issue | Severity | Blocks? |
| --- | --- | --- | --- |
| B-1 | Invalid tool input from the model reaches the user as a misleading error code (`VALIDATION_FAILED`, `FORBIDDEN` or `INTERNAL_ERROR`). | Medium | No. The frontend maps these codes to a generic message (section 15). |
| B-2 | Selections are resolved before the replay check, so retrying a saved selection turn whose target has since changed returns an error instead of the saved reply. | Low | No |

### 6.4 Behaviours that are by design (not defects)

- **Disconnect cancels the turn.** Closing the tab, refreshing the page or tapping stop leaves nothing saved, so the frontend must keep the user's text locally and offer a retry.
- **No event IDs or stream resumption.** Recovery relies on retrying with the same `client_turn_id`.
- **No push updates for card status.** The frontend polls `GET /proposals/:id` while a status is non-final.
- **One turn at a time per conversation**, enforced by the lease (409 `AGENT_CONVERSATION_BUSY`).
- **`done` carries `turn_id` but not saved message IDs.** The frontend reconciles messages by `turn_id` and `role`.
- **History messages do not include `client_turn_id`.**

---

## 7. Proposed frontend architecture

All of this section is **Proposed**.

### 7.1 Principles

1. **Server data in TanStack Query, the live turn in Zustand.** The conversation list, conversation pages and card statuses are server state, so they live in Query caches, as in the rest of Kith. The one in-flight streaming turn is client state that must outlive component unmounts when the user switches conversations, so it lives in a small non-persisted Zustand store (`agentTurnStore`).
2. **One stream owner.** Only `agentTurnStore` opens chat streams. Components subscribe to it and never call `fetch` themselves.
3. **The server is the source of truth for saved messages.** Local turn state is a projection that is dropped as soon as the saved messages arrive. Messages are de-duplicated by `turn_id` and `role`.
4. **Render only what the backend reports.** There is no fake "thinking" timeline. Before the first event the UI shows "Working on it". After that it shows the steps the server sent.
5. **No new design system.** Use the existing Tailwind tokens and `components/ui`. Add only assistant-specific components.
6. **Two dependencies, both justified:** `react-markdown@9.0.1` and `remark-gfm@4.0.0`, for safe Markdown rendering. They are lazy-loaded with the page. The SSE parser is in-house (about 60 lines), because the endpoint is a POST and no library is needed.

### 7.2 Layers

```
Page (pages/assistant)            routing, layout, URL ↔ selected conversation
  │
Components (components/assistant) presentation; read hooks/stores; raise intents
  │
Hooks (hooks/useAgent*.ts)        Query hooks for history & proposals; turn selectors
  │
Store (store/agentTurnStore.ts)   live turn state machine; owns AbortController
  │
Services                          services/agent.service.ts      axios: history, proposals
                                  services/agentStream.service.ts fetch + SSE: chat
  │
Lib                               lib/sse.ts (parser), lib/session.ts (token refresh)
```

### 7.3 Data flow for a send

```
Composer.onSubmit(text)
  → agentTurnStore.send({ workspaceId, conversationId|null, message, selection? })
      creates LocalTurn{clientTurnId, status:'sending'}
      agentStream.service.streamChat(...)  ──events──▶ store.reduce(event)
  ← MessageList renders saved messages (Query) + local turns (store)
on done:
  store writes the saved rows into the Query cache (setQueryData),
  marks the turn settled, invalidates the list and the conversation in the background,
  navigates /app/assistant → /app/assistant/:id for a new conversation
```

---

## 8. Component hierarchy and responsibilities

### 8.1 Tree

```
AssistantPage                          pages/assistant/AssistantPage.tsx
├─ ConversationSidebar                 (lg+: inline panel; <lg: inside HistorySheet)
│  ├─ NewConversationButton
│  ├─ ConversationList
│  │  └─ ConversationListItem          (rename inline, delete via Modal)
│  └─ LoadMoreSentinel
├─ HistorySheet                        (<lg only; Radix Dialog wrapper)
└─ ConversationPane
   ├─ ConversationHeader               (title, history button on mobile, rename/delete menu)
   ├─ MessageList                      (scroll container, role="log")
   │  ├─ LoadEarlierButton
   │  ├─ DaySeparator
   │  ├─ UserMessage                   (text or SelectionChoice chip)
   │  ├─ AssistantMessage
   │  │  ├─ MarkdownText
   │  │  ├─ SelectionCard
   │  │  └─ ProposalCard
   │  │     ├─ ProposalChanges
   │  │     ├─ ProposalActions
   │  │     ├─ TypedConfirmation       (Tier 4)
   │  │     └─ ProposalOutcome
   │  ├─ LiveTurn                      (user text + ActivityLine + streaming MarkdownText)
   │  │  └─ ActivityLine               (current step, disclosure of steps)
   │  ├─ TurnProblem                   (stopped/failed/interrupted + Retry/Edit)
   │  └─ JumpToLatest
   ├─ EmptyConversation                (greeting + StarterPrompts)
   ├─ Composer
   └─ LiveAnnouncer                    (visually hidden aria-live region)
```

### 8.2 Responsibilities

The components are listed in the same order as the tree in 8.1.

#### AssistantPage
- **Responsibility:** Reads `:conversationId` from the URL and lays out the sidebar and pane. Redirects to `/app/assistant` when the ID is unknown (404).
- **Inputs:** route params; `useWorkspace()`.
- **Outputs:** none.
- **State owned:** none. The URL is the source of truth for which conversation is selected.
- **Interacts with:** `ConversationSidebar` and `ConversationPane`.
- **Backend:** none directly.

#### ConversationSidebar / ConversationList / ConversationListItem
- **Responsibility:** Lists conversations grouped by recency (Today, Yesterday, Previous 7 days, Older) using `last_message_at`. Also handles rename, delete and paging.
- **Inputs:** `activeId`; `useAgentConversations()`.
- **Outputs:** navigation; rename and delete mutations.
- **State owned:** local edit mode and the delete-confirm modal only.
- **Interacts with:** the router. It disables delete for the conversation that has the live turn.
- **Backend:** `GET /conversations` (infinite), `PATCH /:id`, `DELETE /:id`.

#### HistorySheet
- **Responsibility:** Hosts `ConversationSidebar` in a left-side Radix Dialog below `lg`, and closes on navigation.
- **Inputs:** `open`, `onOpenChange`.
- **Outputs:** open and close events.
- **State owned:** the `open` flag, held by `ConversationPane`.
- **Interacts with:** `ConversationHeader` (its history button opens the sheet).
- **Backend:** none.

#### ConversationPane
- **Responsibility:** Chooses between the empty state, loading, error and the message list, and hosts the composer.
- **Inputs:** `conversationId | null`.
- **Outputs:** none.
- **State owned:** `historyOpen` (mobile).
- **Interacts with:** `MessageList`, `Composer` and `EmptyConversation`.
- **Backend:** `useAgentConversation(id)`.

#### ConversationHeader
- **Responsibility:** Shows the title and the mobile history button, with an overflow menu for rename and delete (the existing Radix dropdown).
- **Inputs:** `conversation`.
- **Outputs:** rename and delete intents.
- **State owned:** none.
- **Interacts with:** `HistorySheet` and the rename/delete mutations.
- **Backend:** `PATCH /:id` and `DELETE /:id` (through the mutations).

#### MessageList
- **Responsibility:** Merges saved messages with local turns (section 12.4) and owns scroll behaviour: stick to the bottom, keep the scroll position when older pages load, and show the jump pill.
- **Inputs:** `conversationId`.
- **Outputs:** load-earlier intent.
- **State owned:** `atBottom` (an IntersectionObserver on a bottom sentinel).
- **Interacts with:** the message components and `agentTurnStore` selectors.
- **Backend:** `fetchNextPage` (`before` cursor).

#### UserMessage
- **Responsibility:** Renders the user's text as plain text. When `selection` is present, renders a `SelectionChoice` chip ("Chose" with the title and an optional subtitle) and hides the fixed choice text.
- **Inputs:** a `DisplayMessage`.
- **Outputs:** none.
- **State owned:** none.
- **Interacts with:** nothing.
- **Backend:** none.

#### AssistantMessage
- **Responsibility:** Renders the assistant monogram, the Markdown text and at most one card.
- **Inputs:** `message`, `isLatest`.
- **Outputs:** none.
- **State owned:** none.
- **Interacts with:** `SelectionCard` (interactive only when `isLatest` and no live turn) and `ProposalCard`.
- **Backend:** none directly.

#### MarkdownText
- **Responsibility:** Renders restricted Markdown (section 16.2).
- **Inputs:** `text`, `streaming`.
- **Outputs:** none.
- **State owned:** none.
- **Interacts with:** nothing.
- **Backend:** none.

#### SelectionCard
- **Responsibility:** Shows the candidates as a radio group ("Choose the one you mean.") and handles `has_more`.
- **Inputs:** `selectionRequest`, `interactive`.
- **Outputs:** `onChoose(candidate)`, which calls `agentTurnStore.send` with `{ field, selection, title }`.
- **State owned:** the focused option.
- **Interacts with:** `agentTurnStore`.
- **Backend:** `POST /chat`, with the `selected_*` field.

#### ProposalCard (and its children)
- **Responsibility:** The approval UI: summary, tier line, changes, actions, Tier 4 confirmation and outcome.
- **Inputs:** `proposal`, `initialStatus`.
- **Outputs:** approve, reject and confirm mutations.
- **State owned:** the Tier 4 `confirmation_token` and the typed text (component state only).
- **Interacts with:** `useProposal()` and domain query invalidation.
- **Backend:** `GET/POST /proposals/:id[...]`.

#### LiveTurn / ActivityLine
- **Responsibility:** Shows the in-flight turn: the user's text, the current step label, a disclosure listing past steps, and the streaming draft text.
- **Inputs:** a `LocalTurn` from the store.
- **Outputs:** none.
- **State owned:** whether the disclosure is open.
- **Interacts with:** `agentTurnStore`.
- **Backend:** none directly (fed by stream events).

#### TurnProblem
- **Responsibility:** Explains a stopped, failed or interrupted turn and offers Retry, plus "Edit message" when the turn was not saved.
- **Inputs:** a `LocalTurn`.
- **Outputs:** `retry` (same `client_turn_id`), `edit` (puts the text back in the composer and discards the turn).
- **State owned:** none.
- **Interacts with:** `agentTurnStore`.
- **Backend:** `POST /chat`, through the store.

#### JumpToLatest
- **Responsibility:** A pill shown when the user has scrolled up and new content arrives.
- **Inputs:** `visible`, `onClick`.
- **Outputs:** a scroll-to-bottom request.
- **State owned:** none.
- **Interacts with:** `MessageList`.
- **Backend:** none.

#### EmptyConversation / StarterPrompts
- **Responsibility:** The first-run greeting and three or four static starter prompts. Admins see admin-relevant prompts (`useIsAdmin`).
- **Inputs:** `onPick(text)`.
- **Outputs:** a send.
- **State owned:** none.
- **Interacts with:** `Composer` (picking a prompt sends it immediately).
- **Backend:** none.

#### Composer
- **Responsibility:** An auto-growing textarea, with Send and Stop and a character limit.
- **Inputs:** `conversationId`, `disabledReason`.
- **Outputs:** `send(text)`, `stop()`.
- **State owned:** the draft text, kept per conversation in the store's `drafts` map (in memory).
- **Interacts with:** `agentTurnStore`.
- **Backend:** `POST /chat` (through the store).

#### LiveAnnouncer
- **Responsibility:** Polite announcements: "Assistant is replying", step labels (throttled to one per 2 seconds), "Reply ready", and errors.
- **Inputs:** store selectors.
- **Outputs:** none.
- **State owned:** the last announcement.
- **Interacts with:** `agentTurnStore`.
- **Backend:** none.

### 8.3 Existing files to change

| File | Change |
| --- | --- |
| `src/router/index.tsx` | Under the `AppLayout` children: `{ path: '/app/assistant', element: S(AssistantPage) }` and `{ path: '/app/assistant/:conversationId', element: S(AssistantPage) }`. Not under `AdminRoute`. |
| `src/router/routes.ts` | Add `ASSISTANT: '/app/assistant'` and `ASSISTANT_CONVERSATION: (id) => \`/app/assistant/${id}\``. |
| `src/components/layout/Sidebar.tsx` | Insert `{ to: '/app/assistant', label: 'Assistant', Icon: MessagesSquare }` after Dashboard. Add a small dot (`aria-label="Assistant is replying"`) while `agentTurnStore` has a live turn. |
| `src/constants/queryKeys.ts` | Add `agentConversations`, `agentConversation` and `agentProposal` (section 12.1). |
| `src/lib/axios.ts` | Prerequisites P1 and P3 (section 20.2). |
| `src/components/layout/Header.tsx` | On logout: `agentTurnStore.getState().reset()` and `queryClient.clear()` (P2). |
| `src/components/layout/AppLayout.tsx` | Optional: `h-screen` → `h-dvh` (Tailwind 3.4 supports it) for mobile Safari (F5). |

---

## 9. Proposed directory structure

This follows the existing type-based layout (`pages/`, `components/<domain>/`, `hooks/`, `services/`, `store/`, `types/`, `constants/`).

```
frontend/src/
├─ pages/assistant/
│  └─ AssistantPage.tsx
├─ components/assistant/
│  ├─ ConversationSidebar.tsx
│  ├─ ConversationList.tsx
│  ├─ ConversationListItem.tsx
│  ├─ HistorySheet.tsx
│  ├─ ConversationPane.tsx
│  ├─ ConversationHeader.tsx
│  ├─ MessageList.tsx
│  ├─ UserMessage.tsx
│  ├─ AssistantMessage.tsx
│  ├─ AssistantMark.tsx            (monogram)
│  ├─ MarkdownText.tsx
│  ├─ SelectionCard.tsx
│  ├─ proposal/
│  │  ├─ ProposalCard.tsx
│  │  ├─ ProposalChanges.tsx
│  │  ├─ ProposalActions.tsx
│  │  ├─ TypedConfirmation.tsx
│  │  ├─ ProposalOutcome.tsx
│  │  └─ presenters.ts             (tool → title, field labels, value formatting)
│  ├─ LiveTurn.tsx
│  ├─ ActivityLine.tsx
│  ├─ TurnProblem.tsx
│  ├─ JumpToLatest.tsx
│  ├─ EmptyConversation.tsx
│  ├─ Composer.tsx
│  ├─ LiveAnnouncer.tsx
│  └─ __tests__/…                  (or co-located *.test.tsx, matching AdminRoute.test.tsx)
├─ hooks/
│  ├─ useAgentConversations.ts     (list infinite query + rename/delete mutations)
│  ├─ useAgentConversation.ts      (messages infinite query, busy polling)
│  ├─ useProposal.ts               (status query + approve/reject/confirm)
│  └─ useStickToBottom.ts
├─ services/
│  ├─ agent.service.ts             (axios: conversations, proposals)
│  └─ agentStream.service.ts       (fetch + SSE: chat)
├─ store/
│  └─ agentTurnStore.ts
├─ lib/
│  ├─ sse.ts                       (incremental SSE frame parser)
│  └─ session.ts                   (single-flight refresh, used by axios + stream) [P1]
├─ types/
│  └─ agent.ts                     (wire types + zod schemas for stream events)
└─ constants/
   └─ agent.ts                     (limits, selected_* allowlist, error copy, starter prompts)
```

---

## 10. API integration contracts

All paths are under `${VITE_API_BASE_URL}/v1/workspaces/:workspaceId/agent`, and every request carries `Authorization: Bearer <access_token>`. The success envelope is `{ "data": … }` and the error envelope is `{ "error": { "code", "message", "field"?, "details"? } }`. Always key behaviour on `error.code`, never on HTTP status or message text. Every listed endpoint is **Implemented**.

### 10.1 Send a turn — `POST /chat`

Rate limit: `agentLimiter`, 20 requests per minute per user.

**Headers**
- `Content-Type: application/json`
- `Accept: text/event-stream` (exactly this value; anything else gets the JSON contract)
- `Authorization: Bearer …`

**Body** (strict: unknown fields are rejected)

```ts
type ChatRequest = {
  message: string;               // trimmed, 1..8000 chars
  conversation_id: string | null; // null = start a conversation; always sent by this frontend
  client_turn_id: string;        // uuid v4 per send attempt; reused on Retry
  // At most one, and only when answering the latest selection card:
  [selectedField: `selected_${string}`]: string | Record<string, string | null>;
};
// The frontend never sends: viewed_container_id.
```

Allowed `selected_*` fields (`backend/src/agent/validators/read-turn.validator.js`):

- `selected_notification_id`, `selected_contact_id`, `selected_container_id`
- `selected_task`, `selected_task_confirmation`, `selected_task_creation`, `selected_task_reassignment`
- `selected_participant_addition`, `selected_ledger_entry`
- `selected_dispute_entry`, `selected_dispute_resolution`, `selected_dispute_note`
- `selected_container_archive`

Keep this list in `constants/agent.ts`. If a selection card names a field outside the list, render it read-only and log a warning.

**Response, before the stream opens.** These come back as an ordinary JSON error with an HTTP status:

| Status | Code | When |
| --- | --- | --- |
| 400 | `VALIDATION_FAILED` | Bad body |
| 401 | `UNAUTHORIZED` | Token expired or invalid |
| 404 | `NOT_FOUND` | Not a member, or a selected target no longer exists |
| 403 / 422 | `FORBIDDEN` / `BUSINESS_RULE_VIOLATION` | The selected target is no longer allowed for this user |
| 409 | `AGENT_PROPOSAL_STALE` | The selected target changed since the card was shown |
| 503 | `AGENT_SELECTION_UNAVAILABLE` | The selected target could not be read |
| 429 | `RATE_LIMITED` | Rate limited; read the `Retry-After` header |
| 503 | `AGENT_PROVIDER_UNAVAILABLE`, `AGENT_CONVERSATION_UNAVAILABLE` | Provider or conversation store unavailable |

**Response, once streaming.** Status 200 with `Content-Type: text/event-stream`. Events are in section 11. For conversation turns, `turn_started` is always the first frame, so errors from acquire onward (busy, full, conflict, not found, budget, provider and tool failures) arrive as an `error` event. Budget errors carry `retry_after` in the event payload.

**`done.data`**

```ts
type TurnResult = {
  text: string;                  // ≤ 16000
  modelCalls: number; toolCalls: number;  // diagnostics; do not display
  conversation_id: string; turn_id: string;
  proposal?: Proposal;           // at most one of proposal / selection_request
  selection_request?: SelectionRequest;
  replayed?: true;               // the saved reply was returned for a retried client_turn_id
};
```

### 10.2 List conversations — `GET /conversations?limit=&cursor=`

Rate limit: `agentHistoryLimiter`, 120 requests per minute.

- **Query:** `limit` 1–100 (default 20); `cursor` is the opaque `next_cursor` (`[A-Za-z0-9_-]`). Unknown query parameters return 400.
- **Response:** `{ conversations: ConversationSummary[], next_cursor: string | null }`, newest `last_message_at` first. Conversations whose first turn has not finished are hidden.
- **Headers:** `Cache-Control: no-store`.

```ts
type ConversationSummary = { id: string; title: string; turn_count: number;
  created_at: string; updated_at: string; last_message_at: string };
```

### 10.3 Load a conversation — `GET /conversations/:id?limit=&before=`

- **Query:** `limit` 1–100 (default 50); `before` is a positive integer cursor taken from `next_cursor`.
- **Response:**

```ts
type ConversationPage = {
  conversation: ConversationSummary & { busy: boolean };  // busy = a turn holds the lease
  messages: DisplayMessage[];   // oldest → newest within the page
  next_cursor: string | null;   // pass as ?before= for OLDER messages
};
type DisplayMessage = {
  id: string; turn_id: string; role: 'user' | 'assistant'; text: string; created_at: string;
  selection?: { field: string; title: string; subtitle: string | null };   // user only
  proposal?: Proposal;                                                       // assistant only
  proposal_status?: ProposalStatus | null;                                   // with proposal
  selection_request?: SelectionRequest;                                      // assistant only
};
```

- **Errors:** 404 `AGENT_CONVERSATION_NOT_FOUND`, which covers both an unknown ID and someone else's conversation.
- **Pagination:** the first request (no `before`) returns the newest page. "Load earlier" sends `before=<next_cursor>`, and pages are prepended. The model transcript is never included.

### 10.4 Rename and delete

- **`PATCH /conversations/:id`** with body `{ title }`:
  - The title is trimmed to 1–80 characters, with no control characters. Any other field returns 400.
  - Returns a `ConversationSummary`.
- **`DELETE /conversations/:id`** returns `204` with no body and also deletes the messages. Deleting a conversation that is mid-turn makes that turn fail with `AGENT_CONVERSATION_CONFLICT`. The UI prevents this case.

### 10.5 Proposals

Rate limit: `agentActionLimiter`, 60 requests per minute.

```ts
type Proposal = {
  id: string; tool: ProposalTool; tier: 2 | 3 | 4; summary: string;
  parameters: Record<string, unknown>; before: Record<string, unknown>; after: Record<string, unknown>;
  expires_at: string;            // 15 minutes after creation
  secondary_confirmation?: { method: 'typed'; phrase: 'confirm' };  // Tier 4 only
};
type ProposalStatusName = 'pending' | 'expired' | 'approval_pending' | 'awaiting_confirmation'
  | 'confirmation_pending' | 'indeterminate' | 'audit_pending' | 'executed'
  | 'rejection_pending' | 'rejected' | 'failed';
type ProposalStatus = { proposal_id: string; tool: string; status: ProposalStatusName | 'unavailable';
  expires_at?: string; checked_at: string; result?: unknown; [target: string]: unknown };
```

`unavailable` appears only in history. It means the record has passed its 7-day retention or cannot be read.

| Call | Body | Success |
| --- | --- | --- |
| `GET /proposals/:id` | none | `ProposalStatus` (never executes anything) |
| `POST /proposals/:id/approve` | `{}` | Tier 2/3: `{ proposal_id, status: 'executed', result }`. Tier 4: `{ proposal_id, status: 'awaiting_confirmation', confirmation_token, expires_at }`. Retrying returns the same token. |
| `POST /proposals/:id/confirm` | `{ confirmation: 'confirm', confirmation_token }` | `{ proposal_id, status: 'executed', result }` |
| `POST /proposals/:id/reject` | `{}` | `{ proposal_id, status: 'rejected' }` |

Error codes to handle:

- `AGENT_PROPOSAL_EXPIRED` (410)
- `AGENT_PROPOSAL_NOT_FOUND` (404)
- `AGENT_PROPOSAL_DECIDED` (409)
- `AGENT_PROPOSAL_BUSY` (409; retry once after about 1 second)
- `AGENT_PROPOSAL_INDETERMINATE` (do not retry; poll the status)
- `AGENT_PROPOSAL_STALE` (409; the record changed or the card can no longer execute: ask for a new card)
- `AGENT_PROPOSAL_UNAVAILABLE` (503; retry later)
- `AGENT_PROPOSAL_CONFIRMATION_REQUIRED` (409; Tier 4 confirm called before approve)
- `FORBIDDEN` (the role changed since the card was made, or a Tier 4 confirmation token did not match)
- `RATE_LIMITED`

Response shapes vary by tool. Treat `result` and the target fields as opaque, and format them through `presenters.ts` (section 13.7).

### 10.6 Identifiers

| ID | Origin | Use |
| --- | --- | --- |
| `client_turn_id` | Frontend, `crypto.randomUUID()` per send | Idempotency; reused on Retry; a local turn key |
| `conversation_id` | Server (`turn_started`, `done`) | The URL, Query keys, later sends |
| `turn_id` | Server (`turn_started`, `done`, `DisplayMessage.turn_id`) | Reconciling local and saved messages |
| `DisplayMessage.id` | Server (history only) | React key |
| `step.id` | Server, `step_1…` within one turn | Pairing step `started` with `completed` or `failed` |
| `modelCall` | Server, 1…8 within one turn | Grouping drafts for `text_reset` |
| `proposal.id` | Server | Proposal endpoints, Query key |
| `X-Request-Id` (response header) | Server | Shown as "Reference" in error details for support |

### 10.7 Cancellation

- **Stopping a turn:** `AbortController.abort()` on the fetch. The server sees the disconnect, aborts the model call and releases the lease. Nothing is saved, unless the commit was already submitted (section 15).
- **History and proposal requests:** pass the TanStack Query `signal` to axios (`api.get(url, { signal })`).

---

## 11. Streaming and event handling

### 11.1 Transport

`agentStream.service.ts`:

```ts
export async function streamChat(opts: {
  workspaceId: string; body: ChatRequest; signal: AbortSignal;
  onEvent: (e: AgentEvent) => void;
}): Promise<void>
```

1. Get the token with `useAuthStore.getState().session?.access_token`.
2. `fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal, credentials: 'omit' })`. Bearer authentication needs no cookies.
3. On a 401 before the stream opens: call `refreshSession()` from `lib/session.ts` (single-flight, shared with axios) once, then repeat the same request with the same `client_turn_id`. If refresh fails, follow the app's existing session-expired redirect.
4. If `!res.ok`, or the content type is not `text/event-stream`: parse the JSON error with `parseApiError`-compatible logic, read `Retry-After` from the headers, and throw an `AgentRequestError { status, code, message, retryAfter, requestId }`.
5. Otherwise read `res.body.getReader()` through `TextDecoder('utf-8', { stream: true })` into `lib/sse.ts`.
6. **Inactivity watchdog:** reset a 45-second timer on every frame, including `ping`. If it fires, abort and report `interrupted`. 45 seconds is three times the server's 15-second heartbeat.
7. **Terminal frames:** after `done` or `error`, stop reading. If the stream ends without a terminal frame, report `interrupted`.

### 11.2 Parser (`lib/sse.ts`)

- Incremental. It buffers partial frames across chunks and splits on blank lines (`\n\n`, `\r\n\r\n` or `\r\r`).
- Per frame, it reads `event:` and `data:` lines and joins multiple `data:` lines with `\n`. It ignores comment lines (`:`) and the `id:` and `retry:` fields.
- It calls `JSON.parse` on the data and validates it with the zod schema for that event type, in `types/agent.ts`. Schemas are non-strict, so extra fields are ignored for forward compatibility.
- Unknown event types are ignored. A malformed known event is treated as a protocol error: the turn ends as `failed`, with code `AGENT_STREAM_MALFORMED` (client-side).

### 11.3 Events

These are **Implemented**, and the server writes them in strict order.

| Event | Payload | Frontend handling |
| --- | --- | --- |
| `turn_started` | `{ conversation_id, turn_id, client_turn_id, replayed }` | Check that `client_turn_id` matches; ignore the stream if not. Store `conversationId` and `turnId`, and set status `working`. Announce "Assistant is replying". |
| `step` | `{ id, status: 'started' \| 'completed' \| 'failed', kind: 'read' \| 'target' \| 'proposal', label }` | Upsert by `id` into `turn.steps` (insertion order). The current activity is the most recent `started` step. A `failed` step shows an × but is not a turn failure; the turn may still succeed. |
| `text_delta` | `{ delta, modelCall }` | Append to `turn.drafts[modelCall]`. The visible draft is the drafts joined in `modelCall` order. Batch renders with `requestAnimationFrame`. |
| `text_reset` | `{ modelCall }` | Delete `turn.drafts[modelCall]`. That call asked for tools, so its text was provisional. |
| `ping` | `{}` | Reset the watchdog only. Never render. |
| `done` | `{ data: TurnResult }` | Settle the turn (section 12.3). |
| `error` | `{ error: { code, message }, retry_after? }` | Status `failed`. Map the code to copy (section 15.2). If `retry_after` is present, show a countdown. |

**Ordering guarantees the UI can rely on:**

- `turn_started` comes first.
- Each step `started` comes before its `completed` or `failed`.
- `text_reset` comes before the steps of the same model call.
- Exactly one terminal frame (`done` or `error`) ends the stream.

Replays send `turn_started { replayed: true }` immediately followed by `done`, with no steps.

### 11.4 Rendering cadence

- Coalesce deltas so the DOM updates at most once per animation frame.
- While streaming, render Markdown at most every 50 ms, with a plain-text fallback for the trailing partial line.
- When the turn completes, render the final Markdown once.

---

## 12. Conversation and execution state management

### 12.1 Query keys

Add to `src/constants/queryKeys.ts`:

```ts
agentConversations: (w: string) => ['workspaces', w, 'agent', 'conversations'] as const,
agentConversation:  (w: string, id: string) => ['workspaces', w, 'agent', 'conversations', id] as const,
agentProposal:      (w: string, id: string) => ['workspaces', w, 'agent', 'proposals', id] as const,
```

Every key is scoped by workspace, so switching workspaces can never show another workspace's history.

| Query | Hook | Options |
| --- | --- | --- |
| List | `useInfiniteQuery` | `staleTime: 30_000`. `getNextPageParam: p => p.next_cursor ?? undefined`. Refetch on focus. |
| Conversation | `useInfiniteQuery` | `initialPageParam: undefined`. `getNextPageParam: p => p.next_cursor ? Number(p.next_cursor) : undefined` (older pages). `staleTime: 30_000`. `refetchInterval: data?.pages[0].conversation.busy && !localLive ? 3000 : false`, for at most 10 minutes. |
| Proposal status | `useQuery` | `initialData` from `proposal_status`. `refetchInterval` with backoff (1, 2, 4, 8, 15, 30 s) while the status is non-final (`approval_pending`, `confirmation_pending`, `rejection_pending`, `audit_pending`, `indeterminate`), stopping after 5 minutes. Fetch once on mount if `initialData` is null. |

The conversation query reverses the page order for rendering: oldest page first, with messages already oldest-first inside each page.

### 12.2 The turn store

`store/agentTurnStore.ts` uses Zustand and is not persisted.

```ts
type TurnStatus = 'sending' | 'working' | 'done' | 'failed' | 'stopped' | 'interrupted';
type LocalTurn = {
  clientTurnId: string; workspaceId: string;
  conversationId: string | null;      // null until turn_started for new chats
  turnId: string | null;
  message: string;
  selection?: { field: string; payload: unknown; title: string; subtitle: string | null };
  status: TurnStatus;
  steps: { id: string; kind: string; label: string; status: 'started'|'completed'|'failed' }[];
  drafts: Record<number, string>;
  result?: TurnResult;
  error?: { code: string; message: string; retryAfter?: number; requestId?: string };
  startedAt: number;
};
type AgentTurnState = {
  live: LocalTurn | null;                         // at most one in flight per tab
  problems: Record<string /*conv id or 'new'*/, LocalTurn | undefined>;  // last unsettled turn
  drafts: Record<string, string>;                 // composer text per conversation
  send(input): Promise<void>; retry(convKey): Promise<void>; stop(): void;
  discard(convKey): void; reset(): void;
};
```

**Rules:**

- **One live turn per tab.** `send` refuses while `live` is set; the composer shows Stop. The backend enforces one turn per conversation; the frontend enforces one per tab so that the 20/min limit and the UI stay simple.
- **`retry`** resends the problem turn with the **same** `client_turn_id`, message and selection.
- **`stop`** aborts, and moves the turn to `problems` with status `stopped`.
- **`reset`** aborts and clears everything. Call it on logout, and subscribe it to changes of `workspaceStore.activeWorkspaceId`.
- **Persistence:** the store never writes conversation text to storage. The one exception is the outbound-send record in 12.5.

### 12.3 Settling a completed turn

On `done`:

1. Build two `DisplayMessage` rows from the local turn and the `TurnResult`:
   - User row: `id: 'local:' + clientTurnId + ':u'`, `turn_id`, the text, and the selection label.
   - Assistant row: the text, the card, and `proposal_status: null`.
2. `setQueryData(agentConversation(w, id))` to append them to the newest page. If the cache is empty (a new conversation), seed a page with `conversation: { id, title: deriveTitleLikeServer(message), turn_count: 1, busy: false, … }` and `next_cursor: null`.
3. Seed `agentProposal(w, proposal.id)` with `{ status: 'pending', expires_at }`.
4. Set `live = null` and clear the problem slot for this conversation.
5. For a new conversation, `navigate('/app/assistant/' + id, { replace: true })`. Navigate on `done`, not on `turn_started`: a failed first turn deletes the conversation on the server.
6. In the background, invalidate `agentConversations(w)` and `agentConversation(w, id)`, so the server's IDs and title replace the local rows (de-duplicated by `turn_id:role`).

### 12.4 Merging for render

```
rows = flatten(conversation pages)                        // saved, oldest → newest
local = live if live.conversationId === id (or id null and live.conversationId null)
        else problems[id ?? 'new']
if local && local.turnId && rows.some(r => r.turn_id === local.turnId) → drop local (already saved)
render rows, then local (LiveTurn if live, TurnProblem if problem)
```

Keys are `DisplayMessage.id` for saved rows and `clientTurnId` for local turns. Saved rows that replaced local rows keep their scroll position, because only the keys change.

### 12.5 Surviving a page refresh

Before `fetch`, write `sessionStorage['kith.agent.outbound']` = `{ workspaceId, conversationId, clientTurnId, message, selection, at }`. Clear it on any terminal outcome. Wrap every read and write in try/catch.

On page load, if a record exists that is less than 15 minutes old and belongs to the active workspace:

1. Load the conversation, or skip this step for a new conversation.
2. Show a `TurnProblem` saying "Your last message may not have been sent", with **Resend** and **Discard**.
3. **Resend** reuses the `clientTurnId`. If the turn had been saved, the server replays it and nothing runs twice.

This is the only place conversation text touches browser storage. It is session-scoped, and removed on logout and on terminal outcomes.

### 12.6 Cross-feature invalidation after an executed proposal

When approval or confirmation returns `executed`, invalidate the affected domain queries, so other Kith pages show the change:

| Tools | Invalidate |
| --- | --- |
| `mark_notification_read`, `mark_all_notifications_read` | `KEYS.notifications()` (its prefix also covers `KEYS.notificationCount()`) |
| `update_my_profile` | `KEYS.me()`, `KEYS.members(w)` |
| `create_member` | `KEYS.members(w)` |
| Any other tool (tasks, ledger, containers, disputes, participants, contacts) | `['workspaces', w]` (prefix) and `KEYS.notifications()` |

Put this map in `proposal/presenters.ts`, next to the tool titles.

---

## 13. Detailed UI and interaction specifications

### 13.1 Visual direction

The assistant should look like Kith, not like a generic chatbot widget dropped into it. It uses the existing tokens and the existing typeface (Plus Jakarta Sans), with three deliberate choices.

1. **Quiet conversation, loud decisions.**
   - **Assistant replies:** open prose on the page background, with no bubble and no card, at `text-[15px] leading-7 text-text-primary`, with a measure of at most `68ch`.
   - **User messages:** right-aligned with `bg-slate-100 text-text-primary rounded-2xl rounded-br-md px-4 py-2.5`, at most 80% of the width. The bubble is not blue: blue stays reserved for actions.
   - **Approval card:** the one structured, visually weighted element on the page (13.7). The design spends its boldness there, because that is where the user makes a decision about real money and real records.
2. **The assistant's mark is violet** (`accent #7C3AED`). Violet already exists in the token set but is barely used, so it can belong to the assistant alone:
   - A 24px rounded-lg monogram ("K" on `bg-accent/10 text-accent`) at the start of each assistant message.
   - The activity indicator.
   
   Nothing else on the page uses violet. Primary blue stays the colour of buttons and links.
3. **Ledger numerals.** Money and counts in cards use `tabular-nums`, with currency formatted by the existing `CurrencyAmount` component, so changes line up the way they do on Kith's ledger pages.

**Avoid:**
- Gradients, glass effects and shadows on messages.
- Cards around every message.
- All-caps labels.
- Typing-dot animations that imply activity the server has not reported.

### 13.2 Layout

**Desktop (`lg+`):**

```
┌ Kith sidebar (w-64) ┬ History (w-72, border-r) ┬ Conversation ─────────────────────┐
│ Dashboard           │ [+ New chat]             │ Title                    [⋯]     │
│ Assistant  •        │ Today                    │───────────────────────────────── │
│ Containers          │  Rent plan               │        (messages, max-w-3xl,     │
│ …                   │  Overdue tasks           │         centered column)         │
│                     │ Yesterday                │                                  │
│                     │  …                       │ ┌ composer (max-w-3xl) ────────┐ │
│                     │ [Load more]              │ └──────────────────────────────┘ │
└─────────────────────┴──────────────────────────┴──────────────────────────────────┘
```

- **Filling the height:** the page fills `main`. Because `main` is `overflow-y-auto`, the page root must be `h-full flex overflow-hidden`, with its own scroll container (the `MessageList`).
- **Column:** the conversation column is centred, `max-w-3xl px-4 sm:px-6`. The message list scrolls, and the composer stays below it, outside the scroll area.
- **History panel:** `bg-surface-card`. Items are `text-sm`, with the active item in `bg-primary-light text-primary rounded-xl`, the same as the main Sidebar.

**Mobile (below `lg`):**

- The Kith header and the hamburger menu stay.
- The conversation header gets a history button (`aria-label="Conversation history"`) that opens `HistorySheet`, a left sheet `w-[85vw] max-w-sm`.
- The composer is sticky at the bottom with `pb-[max(env(safe-area-inset-bottom),0.75rem)]`.

### 13.3 Messages

- **Spacing:**
  - `space-y-6` between turns and `space-y-2` within a turn.
  - Day separators (`text-xs text-text-secondary`, centred, "Today", "Yesterday", or `d MMM yyyy`) when the date changes.
- **Timestamps:** not shown inline. On hover or focus, a message shows its time (`HH:mm`) in a Radix tooltip. Screen readers get the time through `aria-describedby`.
- **Long replies:** no truncation, and no "show more" button. Code blocks and tables scroll horizontally inside their own container (`overflow-x-auto`), never the page.
- **Markdown elements and styles** (section 16.2 covers restrictions):

  | Element | Style |
  | --- | --- |
  | Paragraphs | `my-3` |
  | Lists | `ul`/`ol` with `pl-5` |
  | Bold | Allowed |
  | Inline code | `bg-slate-100 rounded px-1 text-[13px]` |
  | Fenced code | `bg-slate-50 border border-border rounded-xl p-3 text-[13px] font-mono`, no syntax highlighting |
  | Tables | `text-sm`, `border-b` on rows |
  | Links | `text-primary underline underline-offset-2` |
  | Headings | `font-semibold text-base` (no large headings inside chat) |

- **Copy:** each finished assistant message gets a ghost "Copy" button (lucide `Copy`, `aria-label="Copy reply"`), visible on hover, on focus within the message, and always on touch devices. It copies the plain Markdown source.

### 13.4 Composer

- **Field:** a `textarea` that auto-grows from 1 to 8 lines, then scrolls.
  - `rounded-2xl border border-border bg-surface-card shadow-card`.
  - Focus ring `ring-2 ring-primary/30`.
  - Placeholder: "Ask about your workspace".
- **Keys:**
  - **Enter** sends.
  - **Shift+Enter** inserts a newline.
  - Ignore Enter while `event.nativeEvent.isComposing` (IME input).
  - On touch devices (`(pointer: coarse)`), Enter inserts a newline and only the button sends.
- **Send button:** 36px, `rounded-xl`, primary, `aria-label="Send message"`. It is disabled when the trimmed text is empty or longer than 8000 characters.
- **Stop button:** replaces Send while the turn is live. It is a square icon, `aria-label="Stop reply"`, and **Esc** in the composer does the same.
- **Character count:** appears from 7000 characters (`text-xs text-text-secondary`, "7,412 / 8,000"). It turns `text-danger` above 8000, where sending is blocked.
- **Disabled states.** The composer keeps the text and shows the reason in one line above the field:

  | State | Message |
  | --- | --- |
  | Live turn in another conversation | "Finish or stop the reply in "Title" first" (with a link) |
  | Conversation `busy` from the server | "A reply is still being written. This updates automatically." |
  | `turn_count >= 300` | "This conversation is full. Start a new one to continue." (with a button) |
  | Rate limited | "You're sending messages quickly. Try again in 12s." (countdown from `Retry-After`) |

- **Focus:** the composer is focused on page load (desktop only), after a send completes, after "Edit message", and after switching conversations. Focus is never stolen while the user is selecting text in the message list.
- **Drafts:** kept per conversation in memory (`agentTurnStore.drafts`) while switching conversations.

### 13.5 Agent activity (ActivityLine)

This represents only what the server reports.

| Phase | Display |
| --- | --- |
| `sending` (POST in flight, under 600 ms) | Nothing extra. The user message appears at once. |
| `sending` over 600 ms, or `working` with no steps or text yet | Monogram plus "Working on it". The violet indicator pulses gently (opacity 0.4 to 1, 1.2 s); with `prefers-reduced-motion`, it stays static. |
| Step `started` | The line shows the step's `label` ("Looking up tasks"). Labels come only from the server. |
| Several steps | The line shows the latest started label. A disclosure button, "3 steps", reveals the ordered list. Each item has an icon (spinner for started, `Check` for completed, `X` in `text-danger` for failed) and the label. |
| Text arriving | The draft streams below the activity line. The line stays while steps continue. |
| `text_reset` | The provisional draft is removed with a 150 ms fade. |
| Done | The activity line collapses into the disclosure ("Used 3 steps"), collapsed by default, at `text-xs text-text-secondary` above the reply. With zero steps, show nothing. |
| Turn ran longer than 20 s | Add a secondary line: "Still working. Larger questions can take up to a minute." |

Steps are not saved in history. Reloaded conversations show only the replies. This is accepted.

### 13.6 SelectionCard ("Choose the one you mean.")

- **Content:** the assistant's text is followed by a list of up to 5 candidates as a radio-style group (`role="radiogroup"`; each option is a `button` with `role="radio"`, and arrow keys move between them). Each option shows the `title` in `font-medium` and the `subtitle` in `text-sm text-text-secondary`.
- **Choosing:** tapping an option sends at once (no extra confirm button). The send carries:
  - `message: "That one."` (the constant `SELECTION_MESSAGE` in `constants/agent.ts`)
  - `[selected_field]: candidate.selection`, passed through unchanged
  - a local `selection` label for the optimistic user row
- **The user's row** renders as a chip: "Chose" followed by the title (and subtitle). When `selection` is present, the fixed text is not shown.
- **`has_more: true`:** show a note below the list: "More matches exist. Add details in your message to narrow them down."
- **`status: 'listing'`** (the user asked to see options): the same UI.
- **Older cards:** only the latest assistant message's card is interactive, and only while no turn is live. Older cards render read-only with options at `opacity-60`, with no hover state and `aria-disabled`.
- **Typing instead:** the user can type a new message instead of choosing. The card then becomes historical.

### 13.7 ProposalCard (approval)

This is the page's distinctive element: a ruled "slip" that reads like a ledger line.

```
┃ Needs your approval                                   Expires 14:32
┃ Mark "Tent setup" as completed
┃ ─────────────────────────────────────────────────────────────────
┃ Status        In progress   →   Completed
┃ Note          —             →   Poles returned to Bola
┃ ─────────────────────────────────────────────────────────────────
┃                                         [Reject]   [Approve]
```

- **Container:** `bg-surface-card rounded-2xl border border-border` with a 3px left rule. The rule's colour encodes the tier:

  | Tier | Rule colour | Line text |
  | --- | --- | --- |
  | 2 | `border-l-primary` | "Needs your approval" |
  | 3 | `border-l-warning` | "Admin action. Needs your approval." |
  | 4 | `border-l-danger` | "Sensitive action. Approve, then type confirm." |

  The tier is always stated in text as well; colour is never the only signal.
- **Summary:** `proposal.summary` in `font-semibold`. The text comes from the server; render it as text.
- **Changes** (`ProposalChanges`):
  - A two-column definition grid (`dl`) built by `presenters.ts`.
  - For **update-like tools**, show one row per key present in `after`: label, then `before[key]`, `→`, then `after[key]`. `before` is shown in `text-text-secondary line-through` only where the value changed.
  - For **create-like tools** (`create_task`, `create_container`, `create_member`, `create_ledger_entry`, `raise_dispute`, `add_dispute_note`, `add_participants`), show `after` as "New" rows. Show relevant `before` context, such as the container name, as a muted caption.
  - **Values:** formatted by key (amounts with `CurrencyAmount`, dates with date-fns `d MMM yyyy`, booleans as Yes/No, null as "—", arrays as comma lists, capped at 10 with "+N more"). Unknown keys are humanised (`snake_case` → "Snake case").
  - **Hidden:** `parameters` and IDs (keys ending in `_id`) are never shown.
  - **Unknown tools** fall back to a generic list of `after`.
- **Expiry:** "Expires 14:32", from `expires_at` in local time. In the last 2 minutes it becomes a live "Expires in 1:45", which goes to `aria-live` only at 60 s and at 0. After expiry, the actions are replaced by "Expired. Ask again for a new card." The server stays authoritative and returns 410 if the client clock is wrong.
- **Actions:** `Reject` (Button `secondary`) and `Approve` (Button `primary`). For Tier 4, the label is "Approve, then confirm". While a request is in flight, both are disabled and the clicked one shows a spinner. Double clicks are ignored.
- **Tier 4 confirmation** (`TypedConfirmation`):
  - After approval returns `awaiting_confirmation`, show an inline field: "Type **confirm** to raise this dispute", with the verb taken from the tool title.
  - The **Confirm** button (`danger` variant) enables only on an exact, case-sensitive match of `confirm`.
  - The token is held in component state and never stored or logged. A wrong token returns `FORBIDDEN`; re-approve (which returns the same token) and retry once.
  - If the card loads from history as `awaiting_confirmation`, the token is not available. **Confirm** then calls approve again first (which returns the same token), then confirm.
- **Outcome** (`ProposalOutcome`). Replaces the actions:

  | Status | Display |
  | --- | --- |
  | `executed` | `Check` icon in `success`, "Done", plus the outcome line from `presenters.ts` (for example "Task marked completed"). Domain queries are invalidated (12.6). |
  | `rejected` | "Rejected. Nothing was changed." |
  | `expired` | "Expired. Nothing was changed." |
  | `failed` | "This couldn't be completed. Nothing was changed." with the server message. `AGENT_PROPOSAL_STALE` on approve lands here too, with "This changed since the card was made. Ask again for a new card." |
  | `approval_pending`, `confirmation_pending`, `rejection_pending` | Spinner and "Finishing". Polled. |
  | `audit_pending` | "Applied. Finishing the record." Polled, and a **Finish** button re-sends approve, which completes the audit. |
  | `indeterminate` | "We couldn't confirm whether this finished. Check the record in Kith before trying again." No retry button. |
  | `unavailable` | "Outcome no longer available." Read-only. |

- **New conversation turns** may produce a new card. Old cards keep their own state.

### 13.8 Conversation management

- **New chat:** the button at the top of the history panel (`Plus` icon, "New chat") goes to `/app/assistant`, clears that conversation's problem slot, and focuses the composer. There is no server call until the first send.
- **List grouping:** by local date of `last_message_at`. Each item shows the title only (`truncate`), with no preview because the backend has none. The active item is highlighted. A live turn shows a small violet dot on its item.
- **Paging:** an IntersectionObserver sentinel, with a "Load more" button as a fallback (keyboard and old browsers).
- **Rename:** from the item's menu or the header menu. Inline input, saved on Enter or blur, cancelled with Escape. Validation is 1–80 characters, with errors shown inline. The update is optimistic, with rollback and a toast on error.
- **Delete:** opens the existing `Modal`: "Delete this conversation? Its messages will be removed. Approval cards that were already approved stay done." with buttons **Delete** (danger) and **Cancel**.
  - On success, remove the conversation from the list cache. If it was active, navigate to `/app/assistant`.
  - Disabled while that conversation has the live turn.
- **Empty list:** "No conversations yet. Your chats will appear here."
- **Empty conversation (first run)** (`EmptyConversation`):
  - A heading "What do you want to know about {workspace.name}?" (`text-xl font-semibold`) and the subline "Ask about tasks, contributions or members. Changes always wait for your approval."
  - Starter prompts as `button`s, `rounded-xl border border-border text-sm`. They are static and not page-aware:
    - Members: "What's overdue for me this week?", "Summarize my contributions this month", "Show my open tasks", "Mark all my notifications as read"
    - Admins: also "Which members haven't contributed this cycle?"
- **Loading a conversation:** three skeleton message rows (alternating alignment) and the composer, enabled. Typing during the load is allowed; Send waits for the load.
- **Load earlier:** a top button "Load earlier messages". To keep position, record `scrollHeight` before prepending and restore `scrollTop += newHeight - oldHeight` in `useLayoutEffect`.

### 13.9 Scroll behaviour (`useStickToBottom`)

- **Pinned:** when the bottom sentinel is visible, or within 80 px, new content keeps the view pinned to the bottom.
- **Scrolled up:** if the user scrolls up more than 80 px, auto-scroll stops and the `JumpToLatest` pill appears ("Jump to latest" with a `ArrowDown` icon) when new content arrives.
- **Sending** always scrolls to the bottom.
- **Opening a conversation** scrolls to the bottom instantly. Use `scroll-behavior: auto` for the initial load and smooth scrolling only for the pill, never under reduced motion.

### 13.10 Accessibility

- **Message list:** `role="log"` with `aria-label="Conversation"`, and `aria-live="off"`, so streaming tokens are not read out one by one. `LiveAnnouncer` handles announcements (8.2): the start, throttled step labels, "Reply ready" followed by the first 200 characters of the reply, and errors.
- **Controls:** every icon-only button has an `aria-label`. Focus rings are visible (`focus-visible:ring-2 ring-primary/40`).
- **Keyboard:** the whole page is reachable by keyboard: history list, composer, card actions, disclosure (`aria-expanded`), and the radio group.
- **Contrast:**
  - `text-text-secondary #475569` on white is 7.6:1.
  - Violet `#7C3AED` on its 10% tint (`#F2EBFD`) is 4.9:1, which passes AA for the "K" glyph.
  - Tier rules are decorative, and the tier text carries the meaning.
- **Reduced motion:** the pulse is off, fades become instant, and smooth scrolling is off.
- **Language:** errors and statuses are written in sentence case, in plain words, without apologies (section 15.2).

---

## 14. Responsive design requirements

| Width | Behaviour |
| --- | --- |
| ≥ 1280 | Kith sidebar plus history panel (w-72) plus conversation column (max-w-3xl, centred) |
| 1024–1279 | The same. The history panel narrows to w-64 and the column fills the remaining width. |
| 640–1023 | Kith sidebar becomes a drawer. History moves into `HistorySheet`. The conversation is full width with `px-6`. |
| < 640 | `px-4`. User bubbles go up to 85% of the width. Cards are full width. Card actions stack full width (Approve above Reject) when the width is under 380 px. The before/after grid becomes stacked rows (label above "before → after"). |

Mobile specifics:

- `h-dvh` on the shell (F5).
- The composer has safe-area padding and a 16px base font size, which prevents iOS zoom on focus.
- When the keyboard opens, the composer stays visible through the `dvh` layout, with no JavaScript resizing.
- Touch targets are at least 44×44 px.
- Hover-only affordances (copy, timestamps) are visible or reachable by tap on touch devices.

**Testing widths:** 360×740, 390×844 (iOS with the keyboard open), 768×1024, 1280×800 and 1440×900.

---

## 15. Error handling and edge cases

### 15.1 Scenarios

| # | Scenario | Expected frontend behaviour | Backend support |
| --- | --- | --- | --- |
| 1 | Empty conversation | `EmptyConversation` with starter prompts. No request until the first send. | None needed |
| 2 | First message | Show the user row at once, with the status `sending`. `conversation_id: null` and a new `client_turn_id`. On `done`, navigate to `/app/assistant/:id` and refresh the list. | Implemented |
| 3 | Streaming response | Coalesced deltas. The composer shows Stop. The view stays pinned to the bottom when the user is already there. | Implemented |
| 4 | Slow execution | "Working on it" and the current step label. After 20 s, add "Still working…". The watchdog (45 s with no frames) treats silence as an interruption; pings keep healthy streams alive. | Implemented (ping every 15 s) |
| 5 | Multiple tool calls | Step disclosure, ordered by first appearance. Concurrent `started` steps are allowed. | Implemented |
| 6 | Tool failure | A step `failed` shows an ×. If the turn then fails, the `error` event decides the message (`AGENT_TOOL_FAILED`: "Workspace information couldn't be read. Try again."). | Implemented |
| 7 | Agent or provider failure | `TurnProblem` with copy from 15.2. **Retry** reuses `client_turn_id`. Nothing was saved, so the retry runs fresh. | Implemented |
| 8 | Network disconnection before the response | `fetch` rejects (`TypeError`). Show "You're offline or the connection dropped." with **Retry**. If `navigator.onLine === false`, wait for the `online` event before enabling Retry. | None needed |
| 9 | Stream interrupted (EOF with no terminal frame, or watchdog) | Status `interrupted`: "The reply was interrupted." with **Retry** (same `client_turn_id`). If the server had already committed, the retry returns the saved reply (`replayed: true`) and nothing runs twice. After 2 s, also invalidate the conversation query: if a row with the local `turnId` appears, settle silently. | Implemented (idempotent replay) |
| 10 | Duplicate submission (double Enter, double tap) | `send` is a no-op while `live` is set, and the button disables synchronously. Retries reuse the same `client_turn_id`. A replay of different text returns `AGENT_TURN_CONFLICT` (409), which the frontend treats as a bug: show the generic failure and create a new `client_turn_id` on the next manual send. | Implemented |
| 11 | User stops the reply | `abort()` and status `stopped`: "Stopped. This message wasn't saved." Offer **Retry** and **Edit message**. After 1.5 s, invalidate the conversation to catch a commit that won the race. | Implemented (disconnect cancels; release in `finally`) |
| 12 | Page refresh during execution | The server cancels the turn. On reload, the `sessionStorage` outbound record triggers "Your last message may not have been sent", with **Resend** (same `client_turn_id`) or **Discard** (12.5). If `conversation.busy` is still true, poll every 3 s until it clears. | Implemented (replay, `busy`) |
| 13 | Switching conversations while streaming | The stream keeps running (owned by the store). The previous conversation's history item shows a dot. The new conversation's composer explains the one-at-a-time rule. Returning shows the live turn. | Frontend only |
| 14 | Reloading history | Query refetches. De-duplication by `turn_id:role` prevents doubled rows. Card statuses come from `proposal_status` and are polled if non-final. | Implemented |
| 15 | Auth expiry | Before the stream opens: refresh once and resend the same request (same `client_turn_id`). Mid-stream: no effect, because the token is checked only at the start. History and proposal calls use the fixed axios interceptor (P1). If refresh fails, take the existing session-expired path, after `agentTurnStore.reset()`. | Implemented (cookie refresh); **frontend fix P1 required** |
| 16 | Empty or malformed responses | A zod failure on a known event, or a `done` without the required fields, gives `failed` with "Something went wrong showing this reply. Retry to try again." and logs `requestId` (no payload). An empty `text` with a card is valid: render the card alone. | Server validates replies before sending |
| 17 | Long-running operations | The server limits a turn to 8 model calls, 16 tools and a 30 s timeout per model call, so turns end in bounded time. The UI shows progress and the 20 s note. | Implemented |
| 18 | Mobile constraints | Section 14. Sending blurs nothing, so the keyboard stays open for follow-ups. | None needed |
| 19 | Conversation busy (another tab or device) | `AGENT_CONVERSATION_BUSY` → "A reply is already being written in this conversation." Disable Send and poll `GET` every 3 s until `busy` is false, then refetch and re-enable. The lease expires after 10 minutes at worst. | Implemented |
| 20 | Conversation full (300 turns) | `AGENT_CONVERSATION_FULL`, or `turn_count >= 300` → composer replaced by "This conversation is full." with a **New chat** button. | Implemented |
| 21 | Conversation deleted elsewhere | `GET` 404 → toast "That conversation was deleted.", navigate to `/app/assistant`, invalidate the list. A send to it → `AGENT_CONVERSATION_NOT_FOUND` (in-stream) → same handling. | Implemented |
| 22 | Selected target changed before choosing | `NOT_FOUND`, `FORBIDDEN`, `BUSINESS_RULE_VIOLATION` or `AGENT_PROPOSAL_STALE` (JSON, before the stream) → "That item changed. Ask again to see current options." `AGENT_SELECTION_UNAVAILABLE` → "That item couldn't be read right now. Try again." The card becomes historical. | Implemented |
| 23 | Card expires while open | Live countdown. At 0, the actions are replaced by the expired state. A 410 on approve gives the same state. | Implemented |
| 24 | Approve while the role changed | `FORBIDDEN` → "Your role changed. This card can't be approved now." Read-only. | Implemented |
| 25 | Workspace switch | `agentTurnStore.reset()` aborts any live turn. Keys are workspace-scoped. `WorkspaceSwitcher` already navigates to the dashboard. | Frontend only |
| 26 | Daily allowance used up | `AGENT_BUDGET_EXHAUSTED` with `retry_after` (seconds; can be hours) → "Your workspace has used today's assistant allowance. It resets in about 5 hours." The composer stays usable for typing; Send is disabled until then. | Implemented |
| 27 | Rate limited | `RATE_LIMITED` with `Retry-After` → countdown on the composer. | Implemented |
| 28 | Model sends invalid tool input | In-stream `VALIDATION_FAILED`, `FORBIDDEN` or `INTERNAL_ERROR` **after `turn_started`** → treat as an assistant failure ("The assistant couldn't complete that. Try rephrasing."), never as "you don't have permission". | **Gap B-1.** Frontend mapping now; backend fix in the remediation prompt |

### 15.2 Error copy (`constants/agent.ts`)

| Code | Message | Action |
| --- | --- | --- |
| `AGENT_PROVIDER_TIMEOUT`, `AGENT_PROVIDER_UNAVAILABLE`, `AGENT_PROVIDER_RATE_LIMITED` | "The assistant is busy right now. Try again in a moment." | Retry (after `retry_after` if present) |
| `AGENT_RESPONSE_TRUNCATED`, `AGENT_INVALID_RESPONSE`, `AGENT_INVALID_TOOL_RESULT` | "The assistant couldn't finish that reply. Try again." | Retry |
| `AGENT_TOOL_FAILED` | "Workspace information couldn't be read. Try again." | Retry |
| `AGENT_CONTEXT_LIMIT`, `AGENT_TOOL_RESULT_LIMIT`, `AGENT_BUDGET_REQUEST_TOO_LARGE` | "That request needs too much information. Narrow it down, for example to one container or month." | Edit message |
| `AGENT_STEP_LIMIT`, `AGENT_TOOL_LIMIT` | "That took too many steps. Try a more specific question." | Edit message |
| `AGENT_BUDGET_UNAVAILABLE`, `AGENT_CONTEXT_UNAVAILABLE`, `AGENT_SELECTION_UNAVAILABLE`, `AGENT_CONFIGURATION_ERROR`, `AGENT_BUDGET_CONFIGURATION`, `AGENT_PROVIDER_CONFIGURATION` | "The assistant is unavailable right now. Try again shortly." | Retry |
| `AGENT_CONVERSATION_UNAVAILABLE` | "Conversations are unavailable right now. Try again shortly." | Retry |
| `AGENT_CONVERSATION_BUSY`, `AGENT_CONVERSATION_FULL`, `AGENT_CONVERSATION_NOT_FOUND`, `AGENT_PROPOSAL_STALE` (pre-stream), `AGENT_BUDGET_EXHAUSTED`, `RATE_LIMITED` | See 15.1 | See 15.1 |
| `AGENT_CONVERSATION_CONFLICT`, `AGENT_TURN_CONFLICT` | "This conversation changed while replying. Reload it and try again." | Reload |
| In-stream `VALIDATION_FAILED`, `FORBIDDEN`, `INTERNAL_ERROR` | "The assistant couldn't complete that. Try rephrasing." | Edit message |
| Unknown code | "Something went wrong. Try again." | Retry |

Every `TurnProblem` has a "Details" disclosure showing the code and `X-Request-Id` ("Reference"), so users can report issues.

The codes in this table were checked against `backend/src/agent` on `f377c87`. Section 17.4 adds a check that keeps the table in sync as the backend adds codes. `AGENT_REQUEST_CANCELLED` never reaches the client: the server closes the stream silently after a disconnect.

---

## 16. Security considerations

### 16.1 Scope and data minimisation

- Never send `viewed_container_id`, never derive `selected_*` from the current page, and send `selected_*` only from a server-provided card in the same conversation, against the allowlist (10.1).
- Do not display `modelCalls` or `toolCalls`, and do not log message text, tool labels or card contents. The only exception is `requestId`.
- **P3:** remove or `import.meta.env.DEV`-gate the request and response `console.log` calls in `src/lib/axios.ts`.

### 16.2 Rendering untrusted text

All assistant text, card summaries, candidate titles and conversation titles are model- or user-influenced. Render them only as React text, or through `react-markdown`, with:

- **No HTML:** no `rehype-raw` and no `dangerouslySetInnerHTML` anywhere.
- **Allowed elements:** `p`, `strong`, `em`, `ul`, `ol`, `li`, `code`, `pre`, `blockquote`, `table`, `thead`, `tbody`, `tr`, `th`, `td`, `a`, `h1`–`h4` (rendered as styled `p`/`h3`), `hr`, `br`, `del`.
- **No images:** `img` is not in the list, which blocks tracking pixels and data exfiltration through image URLs.
- **Links:**
  - Only `http:` and `https:` (`urlTransform` returns `''` for any other scheme).
  - Rendered with `target="_blank" rel="noopener noreferrer nofollow"`.
  - Showing the hostname on hover, for example "Opens example.com", is recommended.
- **Ignored Markdown:** autolinked emails, raw HTML and footnotes are not rendered.

### 16.3 Session and storage

- **Access token:** stays in the existing `authStore` (localStorage). The stream uses the same token and `credentials: 'omit'`. Refresh uses the httpOnly cookie, through `lib/session.ts` with `credentials: 'include'` (P1).
- **Conversation text:** never stored in local or session storage, except the short-lived outbound record (12.5), which is removed on outcome and on logout.
- **Logout:** `agentTurnStore.reset()`, `sessionStorage.removeItem('kith.agent.outbound')`, `queryClient.clear()` (P2).
- **Tier 4 token:** component state only. Never placed in the URL, storage, logs or analytics.

### 16.4 Authorization assumptions

- The server enforces membership, ownership (a 404 for others' conversations), roles and the approval rules. The frontend must not hide server errors to fake permission. `useIsAdmin()` only changes the starter prompts.
- The backend does not trust anything in a proposal approve request beyond the ID and the confirmation fields. The frontend must not send extra fields; the strict schemas would reject them.

### 16.5 Abuse and cost

- One live turn per tab, the composer limit of 8000 characters, and server rate limits (20 per minute for chat).
- No automatic retries of chat turns. Every retry is a user action.
- Proposal approve gets one automatic retry, and only on `AGENT_PROPOSAL_BUSY`.

---

## 17. Testing strategy

Tools already present:

- Vitest with jsdom and Testing Library (`frontend/vitest.config.ts`, `frontend/tests/setup.ts`).
- Playwright (`frontend/playwright.config.ts`, `frontend/e2e/`).

No mock-server library is installed. Use a `fetch` stub that returns a `Response` whose body is a `ReadableStream` built from fixture frames (`tests/helpers/sse.ts`). For axios calls, use `vi.mock('@/services/agent.service')`, or axios adapters in hook tests.

### 17.1 Unit tests

| Target | Cases |
| --- | --- |
| `lib/sse.ts` | A frame split across chunks at every byte offset. A multi-byte UTF-8 character split across chunks. `\r\n` endings. Several frames in one chunk. Comment lines. Multiple `data:` lines. A trailing partial frame at EOF. An unknown event is ignored. |
| Event schemas | Every server event fixture parses. Extra fields are ignored. Missing required fields are rejected. |
| `agentTurnStore` | The reducer for each event. `text_reset` removes only its own `modelCall`. Steps upsert by ID. `done` writes the Query cache and clears `live`. `stop` gives `stopped`. `retry` reuses `client_turn_id` and the selection. `reset` aborts. `send` while live is a no-op. |
| Request builder | Never includes `viewed_container_id`. Includes exactly one allowlisted `selected_*` only for card choices. Always sends `conversation_id` (null for new) and a UUID `client_turn_id`. |
| Merge (12.4) | A local turn is dropped when a saved row with the same `turn_id` exists. Local and saved rows are never duplicated. Order is preserved. |
| `presenters.ts` | Every tool in the proposal list has a title. Values are formatted. `_id` keys are hidden. Unknown tools fall back to generic. |
| Error map | Every code in a backend code fixture has copy. In-stream `FORBIDDEN` maps to the assistant-failure copy. |

### 17.2 Component tests

| Component | Cases |
| --- | --- |
| `Composer` | Enter sends. Shift+Enter makes a newline. IME composition does not send. Disabled when empty or over 8000. The counter appears at 7000. Stop shows while live, and Esc stops. Each disabled-state message appears. |
| `ActivityLine` | No steps gives "Working on it". Labels come only from events. The disclosure count and icons are right. A failed step shows ×. Reduced-motion snapshot (no animation class). |
| `MarkdownText` | Renders lists, code and tables. `<img>`, raw `<script>` and `javascript:` links render as text or are dropped. Links get the correct `rel`. |
| `SelectionCard` | Radio semantics and arrow keys. Choosing sends the field and payload verbatim. Older cards are inert. The `has_more` note appears. |
| `ProposalCard` | Tier text and colours. Approve calls the endpoint. `executed` gives the outcome and invalidations. Tier 4: the typed confirm gate is exact and case-sensitive; a history `awaiting_confirmation` calls approve then confirm. Expired, failed, indeterminate (no retry) and audit_pending (**Finish**). Busy gets one retry. |
| `ConversationList` | Grouping by date. Infinite paging. Rename (validation, optimistic, rollback). Delete via the modal. Delete is disabled for the live conversation. |
| `MessageList` | Stick to bottom versus the jump pill. Load earlier keeps the scroll position (assert `scrollTop` adjustment). |

### 17.3 Conversation lifecycle and API integration tests

These are hook and page tests with stubbed `fetch` and axios:

1. A new chat streams, completes, navigates to `/app/assistant/:id`, and the list is invalidated.
2. A follow-up in an existing conversation appends without duplicates after the background refetch.
3. Interruption, then Retry with the same `client_turn_id`, gives `turn_started { replayed: true }` and `done`, and exactly one pair of rows.
4. Stop, then the refetch shows the saved row, and the problem state clears.
5. Refresh recovery: the outbound record shows the resend prompt, and resend uses the stored `client_turn_id`.
6. `AGENT_CONVERSATION_BUSY` polls until `busy: false`.
7. A 401 before the stream opens refreshes once and repeats the request with the same body.
8. A workspace switch aborts the live turn and shows no cross-workspace data.

### 17.4 Contract checks against the backend

- Keep fixtures in `frontend/tests/fixtures/agent/` that are copied from the backend tests' payloads: done, step and error events, the conversation page and proposal statuses.
- Add a script, `npm run check:agent-contract`, that greps `backend/src/agent` for `AGENT_[A-Z_]+` codes and `selected_*` fields, and fails if `constants/agent.ts` is missing any.

### 17.5 End-to-end (Playwright)

Use `page.route('**/agent/chat', …)` to fulfil with SSE fixture bodies, and `**/agent/conversations*` and `**/agent/proposals/*` with JSON. Run against `npm run dev`.

1. Signed-in member opens Assistant from the sidebar, picks a starter prompt, sees the steps, then the reply, and the conversation appears in history.
2. Ambiguous request: the selection card appears, the user chooses a candidate, an approval card appears, the user approves and sees "Done".
3. Tier 4: approve, type confirm, then done. A wrong phrase keeps Confirm disabled.
4. Stop mid-stream, then Retry.
5. Rename and delete a conversation.
6. Mobile 390×844: the history sheet opens and closes, the composer is visible with the keyboard, and cards stack.
7. No other page shows an assistant entry point. Visit the dashboard, a container, the ledger and tasks, and assert there is no element with `data-testid^="assistant-"` outside `/app/assistant` and the sidebar link.

### 17.6 Accessibility

- Add `@axe-core/playwright@4.10.1` as a dev dependency (optional but recommended). Run axe on the empty state, a conversation with cards, and the history sheet.
- Manual: keyboard-only walkthrough, VoiceOver and NVDA announcements (start, steps, reply ready, errors), and 200% zoom.

### 17.7 Definition of done (must pass)

1. No duplicate messages after retry, stop, refresh or refetch (17.3, cases 2–5).
2. Retry always reuses `client_turn_id`. A new send always creates a new one.
3. `viewed_container_id` is never sent, and there are no assistant entry points outside the page and the sidebar (17.1, 17.5 case 7).
4. Approval cards reflect server status after reload, and Tier 4 cannot be confirmed without the exact phrase.
5. Untrusted text cannot produce HTML, images or non-HTTP links.
6. 401 refresh works for both axios and the stream (P1).
7. Logout leaves no conversation data in memory or storage.
8. axe reports no serious or critical violations, and the keyboard-only flow completes.

---

## 18. Implementation roadmap

Phases follow the dependencies. Each phase ends with its tests passing.

| Phase | Work | Depends on | Exit criteria |
| --- | --- | --- | --- |
| 0. Prerequisites | Backend migration applied in dev and staging (20.1). P1 `lib/session.ts`, with the axios interceptor fixed to cookie refresh. P2 logout clears the query cache. P3 dev-only logging. | none | A 401 refreshes without logging out. Logout clears the cache. Conversation endpoints return 200 on staging. |
| 1. Contract layer | `types/agent.ts` (types and zod event schemas), `constants/agent.ts`, `lib/sse.ts`, `services/agent.service.ts`, `services/agentStream.service.ts`, query keys. Contract fixtures and the check script. | 0 | 17.1 parser, schema, request-builder and error-map tests are green. |
| 2. Turn store | `store/agentTurnStore.ts` (send, stop, retry, reset, settle into the Query cache, outbound record). | 1 | Store tests and 17.3 cases 1–5 with stubs. |
| 3. Page shell and navigation | Routes, sidebar item, `AssistantPage`, `ConversationPane`, `MessageList` (saved rows only), `Composer`, `EmptyConversation`, `useStickToBottom`. | 1 | A user can open the page, see the empty state and send (wired to the store from phase 2). |
| 4. Streaming UI | `LiveTurn`, `ActivityLine`, `TurnProblem`, `LiveAnnouncer`, `MarkdownText` (with dependencies). | 2, 3 | Streaming, steps, stop, retry and refresh recovery work against staging. |
| 5. History | `ConversationSidebar`, `ConversationList` (infinite, grouping), rename and delete, `HistorySheet`, load earlier, busy polling. | 3 | 17.2 list and message-list tests. Manual check with 50 or more conversations. |
| 6. Cards | `SelectionCard`, `ProposalCard` family, `presenters.ts` for all 17 tools, `useProposal` polling, domain invalidation. | 4 | 17.2 card tests. End-to-end flows 2 and 3 against staging, with a seeded workspace. |
| 7. Polish and quality | Responsive pass (section 14), reduced motion, copy review, axe, e2e suite, the `h-dvh` change. | 5, 6 | Definition of done (17.7). |

Phases 5 and 6 can run in parallel after phase 4.

---

## 19. Open questions and assumptions

| # | Question or assumption | Recommendation |
| --- | --- | --- |
| Q1 | Adding `react-markdown` and `remark-gfm`. Models reply in Markdown, and a hand-written renderer is more risk than these two well-known packages. | Approve. They are lazy-loaded with the page, so they do not affect initial load. |
| Q2 | Should a stopped or failed user message be saved on the server? Today it is lost on the server, and the frontend keeps it locally for Retry or Edit. | Keep the current behaviour for v1. Revisit if users report lost questions. |
| Q3 | Keeping the stream alive when navigating to other Kith pages. The store design supports it. The alternative is to abort on leaving `/app/assistant`. | Keep it alive, with the sidebar dot. Abort on logout or workspace switch. |
| Q4 | Starter prompts wording. Proposed in 13.8. | Product to confirm the copy. The prompts stay static. |
| Q5 | Step history is not saved, so reloaded conversations do not show which steps ran. | Accept for v1. A backend change would be needed to save steps. |
| A1 | All active members can use the assistant. Roles only change which tools the server exposes. | Matches the backend (`requireMembership`) and the agreed decision. |
| A2 | Names: "Kith Assistant" as the page heading and "Assistant" in the sidebar. No other page sets `document.title`, so this one does not either. | Agreed earlier. |
| A3 | Deployments do not buffer SSE (nginx `X-Accel-Buffering: no` is already sent), and idle timeouts exceed 15 s. | Verify on staging in phase 4. |
| A4 | English only, like the rest of the frontend. | Keep all copy in `constants/agent.ts` to ease later localisation. |

---

## 20. Backend dependencies and blockers

### 20.1 Backend

| ID | Item | Status | Blocks | Action |
| --- | --- | --- | --- | --- |
| D-1 | Apply the "AGENT CONVERSATIONS" section of `migrations/001_schema.sql` to every environment. Until then, all conversation calls return 503 `AGENT_CONVERSATION_UNAVAILABLE`. | Required | **Yes**, phase 0 | Run the migration and smoke-test `GET /agent/conversations`. |
| D-2 | Run `backend/tests/integration/database/agent-conversations.test.js` on the Docker stack. | Not yet run | No | Run in CI before merging the backend branch. |
| D-3 | Merge `feat/ai-agent-chat-backend` (`fe13c75`, `f377c87`) so staging has the new endpoints. | Pushed to `origin`, not merged | **Yes** for staging | Open a pull request and merge after D-1 and D-2. |
| B-1 | Invalid tool input from the model surfaces as `VALIDATION_FAILED` (400), `FORBIDDEN` (403) or `INTERNAL_ERROR` instead of an agent error code. Source: `read-loop.service.js`, around lines 531–553 (`JSON.parse(call.arguments)` → `ValidationError`; a disallowed tool name → `ForbiddenError`; `definition.parameterSchema.parse` → `ZodError`). Before the stream opens (stateless JSON calls), the response can also include Zod `details` describing the model's arguments. | Open | No | See `KITH_AGENT_BACKEND_REMEDIATION_PROMPT.md`. The frontend maps these codes in-stream (15.2, row 28). |
| B-2 | `chat.service.js` `runChatTurn` resolves `selected_*` targets before `runConversationTurn` checks for a replay. A retry of a saved selection turn whose target has since changed or been deleted gets a 404/409 instead of the saved reply. | Open | No | See the remediation prompt. The frontend shows the "item changed" message (15.1, row 22). |

### 20.2 Frontend prerequisites (phase 0)

| ID | Fix | Files |
| --- | --- | --- |
| P1 | Add `lib/session.ts`, exporting `refreshSession(): Promise<string>`. It is single-flight, posts `${VITE_API_BASE_URL}/v1/auth/refresh` with `credentials: 'include'` and no body, stores the new `access_token` via `useAuthStore.setSession`, and rejects on failure. Use it in the axios 401 interceptor (replacing the `refresh_token` body) and in `agentStream.service.ts`. Remove or rewrite `authStore.refreshAccessToken`. | `src/lib/axios.ts`, `src/store/authStore.ts`, new `src/lib/session.ts` |
| P2 | On logout: `queryClient.clear()`, `agentTurnStore.getState().reset()`, and remove the outbound record. | `src/components/layout/Header.tsx` (and any other logout path) |
| P3 | Gate the axios `console.log` calls behind `import.meta.env.DEV`, or remove them. | `src/lib/axios.ts` |
