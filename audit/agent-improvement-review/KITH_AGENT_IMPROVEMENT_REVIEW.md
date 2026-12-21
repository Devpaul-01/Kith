# Kith Agent — Product & Capability Improvement Review

**Branch reviewed:** `feat/ai-agent` @ `1667f8d` (clean working tree; nothing was modified, committed or pushed).
**Scope note:** `main` contains no agent code. The agent lives on `feat/ai-agent`, so that is what was reviewed.
**Method:** static code reading of `backend/src/agent/**`, `frontend/src/components/assistant/**`, `frontend/src/{store,services,constants,types}/agent*`, `migrations/001_schema.sql` (agent section), `backend/src/routes/*`, plus a runtime load of the tool registries to measure real tool and prompt sizes. The existing agent unit suites were run: **199 suites / 9,488 tests, all passing** (`npx jest tests/unit/agent`).
**Setup side-effect:** `npm ci --ignore-scripts` was run in `backend/` to load the registries. `node_modules` is git-ignored; no tracked file changed.

**What I did NOT do (limits of this review):** I did not run the app, hit a live database, or call a real provider. I have no production usage data, so every token and cost figure below is derived from byte sizes and is marked as an estimate. I did not read every proposal-service implementation line by line (I read the registry, the proposal state machine, tool names, tiers, roles and parameter schemas for all of them). Frontend review is static (no device testing). Items I could not verify are labeled **(unverified)**.

---

## 1. Executive summary

**The agent is well engineered where it matters most.** The write path is a genuine propose, approve, execute design: the model never supplies IDs for write targets, never executes a mutation, and every change goes through a server-owned proposal with CAS state transitions, re-validation at approval time, audit rows, a typed second confirmation for the most destructive tier, and an "indeterminate, never re-execute" rule for uncertain outcomes. Conversation turns are leased, idempotent on `client_turn_id`, and committed atomically. Provider replies, tool results and stored history are schema-validated at every boundary. The 9,488 passing tests are real evidence of discipline. **Do not rebuild any of this.**

**The biggest problems are not safety problems. They are cost, truthfulness of the product surface, and a few places where one bad model output wastes a whole turn.**

1. **The budget silently leaks on provider failures (verified).** When a provider call fails without reporting usage (429, timeout, 5xx), the reservation (about 15K tokens for an admin turn) is kept as charged for the rest of the day (`budget-scripts.js:62`, `'held'`). On a free-tier provider that rate-limits often, roughly 130 failed attempts exhaust a workspace's 2M daily allowance with zero user value. (REC U-01)
2. **Every model call carries about 40 KB of fixed overhead for admins (measured).** Tool definitions are about 33.7 KB plus a 6.6 KB system prompt before any history. That is roughly 10–13K tokens per call, and a turn is at least 2 calls. Add 12 turns of replayed history, including full tool results the system prompt itself tells the model not to trust, and a few conversations can burn the entire workspace day. (REC C-01, C-02)
3. **One malformed tool call kills the whole turn (verified).** Bad arguments throw `AGENT_INVALID_TOOL_CALL` (HTTP 502) instead of being returned to the model as a correctable tool error. The user sees "Try rephrasing" for what is a model formatting error, and the tokens are already spent. (REC A-01)
4. **The assistant advertises things it cannot do correctly.** Starter prompt "Summarize my contributions this month" has no period-aware summary tool, and the prompt forbids the model from doing arithmetic. "Show my open tasks" requires one `list_tasks` call per container, because `container_id` is required. (REC T-01, T-02, F-02)
5. **A built feature is unreachable.** The backend supports `viewed_container_id` ("this event" resolution), but the frontend never sends it (no match anywhere in `frontend/src`). The assistant is a standalone page with no entry point from container, member or task screens. (REC F-01)
6. **Real capability gaps where the app already supports the operation** (service or route exists, agent has no tool): admin task edits (title, description, due date), adding a whole group to an event, workspace announcements, restoring a deleted container, creating and updating milestones (the agent can only delete them), and expenses.
7. **Budgets are per workspace only.** One member can consume the whole workspace's allowance, and there is no global ceiling across workspaces. (REC U-02, U-03)
8. **Privacy:** every read-tool result (member names, amounts, dispute text, up to 64 KB) is written to application logs at `info` level (`tool-registry.service.js:358`). Conversation transcripts persist with no retention policy or export path. (REC B-01, B-02)

**Voice input:** worth a small, low-risk experiment (transcribe, then review and edit, then send), not a build-out. Details in section 9.

**First batch to ship:** B-01 (log redaction), U-01 (budget refund on provider failure), A-01 (repair loop), A-02 (graceful step limit), C-01 (history compaction), F-02/F-03 (truthful starter prompts). All small to medium, all high confidence.

### Summary table

| ID | Recommendation | Priority | Effort | Impact |
|---|---|---|---|---|
| B-01 | Stop logging full read-tool results and parameters | P0 | Small | High |
| U-01 | Refund budget reservations when the provider did not process the request | P1 | Small | High |
| A-01 | Return invalid-argument errors to the model for one repair attempt | P1 | Small | High |
| A-02 | Force a final answer instead of failing at the step/tool limit | P1 | Small | Medium |
| C-01 | Compact replayed history (drop old tool payloads, keep proposal refs) | P1 | Medium | High |
| C-02 | Trim fixed per-call tool/prompt overhead (measure, then prune) | P1 | Medium | High |
| T-01 | `list_my_tasks`: cross-container task list for the caller | P1 | Small | High |
| T-02 | `get_contribution_report`: period-aware, service-computed totals | P1 | Medium | High |
| T-03 | `update_task_details` (admin edits title/description/due date) | P1 | Small | Medium |
| T-04 | `add_participants_from_group` | P1 | Medium | High |
| T-05 | `announce_to_workspace` (draft, preview audience, approve) | P1 | Medium | High |
| F-01 | Send `viewed_container_id`; add "Ask assistant" entry points | P1 | Medium | High |
| F-02 | Honest, role-aware empty state that shows write capabilities | P1 | Small | Medium |
| F-03 | Replace starter prompts the tools cannot answer | P1 | Small | Medium |
| U-02 | Per-member share of the workspace allowance | P1 | Medium | Medium |
| U-03 | Global provider-level ceiling | P1 | Small | High |
| B-02 | Retention policy and export/delete coverage for agent conversations | P1 | Medium | Medium |
| B-03 | Duplicate-payment guard on money cards | P1 | Small-Medium | High |
| P-03 | Next-step chips after an approved card (skip re-resolution) | P2 | Medium | High |
| P-04 | Batch confirm of pending payments (validate first) | P3 | Medium-Large | Medium |
| T-06 | Expenses via the agent (after verifying ledger service) | P2 | Medium | Medium |
| T-07 | Create/update milestones (agent can only delete today) | P2 | Small | Low |
| T-08 | `restore_container` (undo for deletion) | P2 | Small | Medium |
| T-09 | Public link generation (one-time reply mechanism exists) | P2 | Medium | Medium |
| T-10 | `remind_members` (needs a new backend capability) | P2 | Large | High |
| A-03 | Run independent read tools in parallel | P2 | Small | Low |
| A-04 | Server-side overall turn deadline | P2 | Small | Medium |
| A-05 | "Refresh expired card" without a new model turn | P2 | Medium | Medium |
| F-04 | Usage indicator and soft warning before exhaustion | P2 | Medium | Medium |
| U-04 | Admission check so a turn is not started that cannot finish | P2 | Small | Medium |
| U-05 | Budget fail-open circuit breaker | P2 | Small | Low |
| V-01 | Voice input experiment (transcript, review, send) | P2 | Medium | Medium |
| P-01 | Weekly "needs attention" digest answer (no new write tools) | P2 | Medium | High |
| P-02 | Draft-an-announcement and member-message drafting | P3 | Small | Medium |
| T-11 | Remove group member; convert-to-recurring | P3 | Small | Low |
| X-01 | Consolidate the 40 `selected_*` request fields | P3 | Large | Low |

---

## 2. Existing agent architecture (verified from code)

**Request path.** `POST /v1/workspaces/:id/agent/chat` (`routes/chat.routes.js`, `controllers/chat.controller.js`) leads to `services/chat.service.js`, which builds the workspace budget and provider, then to `conversation.service.runConversationTurn`, which leases the conversation, replays model history, and calls `read-loop.service`. The reply streams as SSE (`turn_started`, text deltas, step events, `done` or `error`), with a heartbeat every 15 s (`AGENT_STREAM_HEARTBEAT_MS`).

**Context.** The server builds auth context (`userId`, `member`, `workspace`) from middleware, never from model data (`context.service.assertAgentContext`). Each turn starts with a server-run `get_my_context` read (role, display name, workspace, currency). Role is part of the stored history: a role change resets model history but keeps display history.

**Tools.**
- *Read tools* (tier 0–1): `tool-registry.service.js`. 25 are visible to members and 35 to admins. Results are wrapped in an `untrusted_tool_result` envelope, capped at 64 KB.
- *Write tools* (tier 2–4): 41 definitions in `proposal-registry.service.js` (10 member-level, 31 admin-only). A write tool is offered to the model **only if the client sent a matching `selected_*` field** (40 fields in `constants/agent.ts`), or for a few global ones. Otherwise the model calls `select_target(purpose, query[, member_query])`, and the server returns a candidate list. The user taps a candidate and the client sends `message: "That one."` plus the `selected_*` payload (`MessageList.tsx:62`).
- A write call must be the **only** tool call of its model response. It creates a proposal (stored in Redis, 15-minute expiry, 7-day receipt retention) and the turn **ends with a deterministic server message** and an approval card.

**Approval flow.** `proposal.service.js`: `pending → approving → (tier 4: awaiting_confirmation → confirming) → executing → applied → executed`, with CAS in Redis, re-validation of the live record at approval, `assertCurrentActor` (fresh membership and role), and audit stages `proposed/approved/confirmed/executed/failed/rejected`. `executing` can never be reclaimed (an uncertain result becomes `AGENT_PROPOSAL_INDETERMINATE`, never a second execution).

**Limits.** Per turn: 8 model calls, 16 tool calls, 8,000-char messages, 16,000-char replies. History: last 12 turns, 192 KB. Conversation: 300 turns. Rate limits: 20 chat requests/min/user, 60 approvals/min/user, 120 history calls/min/user.

**Providers.** Ordered fallback list `AGENT_PROVIDERS` (default `gemini,mistral`; `groq` optional). All go through one OpenAI-style adapter. `maxCompletionTokens` defaults to 2048 and timeout to 30 s per call. Fallback occurs only before any text streamed.

**Budget.** Redis hash per **workspace** per UTC day (`AGENT_WORKSPACE_TOKEN_LIMIT`, default 2,000,000 tokens). Each model call reserves `ceil(requestBytes/3) + maxCompletionTokens`, then settles to the provider's reported usage. Reserve and settle are atomic Lua scripts.

**Persistence.** Postgres tables `agent_conversations` (including `model_history` JSONB with tool calls and results) and `agent_messages` (display rows). Access is service-role-only `SECURITY DEFINER` RPCs; `REVOKE ALL` from public roles; `ON DELETE CASCADE` to workspace, member and user.

**Frontend.** Standalone route `/app/assistant/:conversationId?`. Turn state lives in a Zustand store (survives navigation), an outbound queue in local storage recovers interrupted sends, SSE parsing has a 45 s silence watchdog, error codes map to plain-language copy (`constants/agent.ts`), and a candidate picker (`SelectionCard`) and approval cards (`proposal/*`) render server-built data.

### Things this design gets right (keep)
- Model never supplies write-target IDs. Selection is server-built and re-validated.
- One write per turn, deterministic post-proposal text (no model prose about what "happened").
- Atomic conversation lease plus idempotent retries via `client_turn_id`.
- Fresh permission check at approval; stored history is re-validated and never trusted blindly.
- Tier 4 typed confirmation with a server-held token.
- Error copy that avoids implementation detail and offers a concrete next action.

---

## 3. Capability and tool inventory

### 3.1 Application capabilities (from `backend/src/routes/*`)

| Area | Operations in the app |
|---|---|
| Containers | list, get, create, update, delete, **restore**, complete, **convert-to-recurring**, archive, **generate-public-link**, summary, cycles, cycle override |
| Participants | list, add, **add from group**, update, remove, set-target, target-history, cycle-targets |
| Ledger | list, get, create, **update**, delete, proof upload/confirm/delete/url, confirm, dispute, add-correction, summary, export. Entry types: `contribution`, `expense`, `correction`, `reversal`, `carry_forward` |
| Tasks | list, create, bulk-create, get, **update (admins: title, description, assignee, due date, status, order)**, delete, reassign, status override, admin-confirm, proof upload/confirm/delete, export |
| Members | list, create (incl. proxy), get, update, delete, engagement, profile-history, contribution-summary |
| Groups | list, create, get, update, delete, add members, **remove member** |
| Disputes | list, get, note, resolve (raise is on the ledger route) |
| Milestones/timeline | timeline, **create, update**, get, delete, photo upload |
| Workspace | get, update, delete, **settings**, **announce**, search, audit log (+export), dashboard, overdue summary, avatar, ledger export |
| Invites | create, list, revoke |
| User | profile, contacts, avatar, push token, notification preferences, data export, password |
| Notifications | list, count, mark read, read-all |

Bold = no agent tool today.

### 3.2 Agent tools today

**Read tools (35 for admins, 25 for members)**
`get_my_context`, `find_member|container|tasks|ledger_entries|disputes|group`, `get_dashboard`, `list_containers`, `get_container`, `list_members`, `get_member`, `get_container_summary`, `get_ledger_summary`, `get_member_contribution_summary`, `list_tasks`, `get_task`, `list_ledger_entries`, `get_ledger_entry`, `list_notifications`, `get_unread_count`, `list_groups`, `get_dispute`, `get_timeline`, `get_milestone`. Admin-only: `get_overdue_summary`, `get_member_engagement`, `list_cycles`, `get_group`, `list_disputes`, `list_invites`, `get_audit_log`, `list_participants`, `get_target_history`, `get_cycle_targets`.

**Write tools (41; tier / min role)**
- *Tier 2, member:* `mark_notification_read`, `mark_all_notifications_read`, `update_my_profile`, `delete_contact`, `update_task`, `add_dispute_note`, `create_ledger_entry`.
- *Tier 3, admin:* `admin_confirm_task`, `create_task`, `bulk_create_tasks`, `reassign_task`, `archive_container`, `update_container`, `create_container`, `confirm_ledger_entry`, `create_group`, `update_group`, `add_group_members`, `create_invite`, `create_member`, `update_member`, `add_participants`, `add_participants_batch`, `update_participant`.
- *Tier 4:* `raise_dispute` (member), `delete_ledger_entry` (member), `delete_proof` (member); admin: `resolve_dispute`, `add_correction`, `revoke_invite`, `delete_group`, `record_contribution_for_member`, `set_target`, `override_cycle`, `override_task_status`, `complete_container`, `delete_container`, `remove_participant`, `delete_member`, `delete_task`, `delete_milestone`.

Plus the server-side `select_target` resolver.

### 3.3 Capabilities not exposed

See sections 4 and 5. Deliberately UI-only candidates (keep unavailable): workspace deletion, password and account changes, data export, file/proof/photo/avatar uploads, push-token registration, workspace settings, audit-log export, bulk exports, and `profile-history`.

### 3.4 Measured prompt and tool sizes (admin vs member)

| Measure | Member | Admin |
|---|---|---|
| Read tools offered | 25 | 35 |
| Write tool definitions in registry | 10 | 41 |
| Baseline tools JSON (reads + 4 always-offered writes) | 19.8 KB | 33.7 KB |
| Baseline system prompt | 6.6 KB | 6.6 KB |
| All reads and writes plus full prompt (worst case) | 27.9 KB + 10.4 KB | 79.3 KB + 44.2 KB |

Baseline bytes per call (before history): about 26.4 KB for members and about 40.4 KB for admins. At 4 bytes/token that is about 6.6K and 10.1K tokens, and at the code's own 3 bytes/token margin about 8.8K and 13.5K tokens. These are estimates; real `usage` is already logged per call (see section 8).

---

## 4. Missing tool and capability recommendations

Each proposal follows the same pattern as existing write tools: a server-built proposal, approval card, audit row, `selected_*` target resolution where a record is acted on, and re-validation at approval. Reuse `proposal-registry.service.js`, `target-resolution.service.js`, `proposal-prompt` sections and the per-domain `*-proposal.service.js` shape (copy the closest existing one, listed per item).

### T-01 `list_my_tasks` (read) — P1, Small, High impact, Confidence High
- **Current:** `list_tasks` requires `container_id` (`validators/task-tools.validator.js`). `get_dashboard` returns only counts and `next_due` for the caller (`dashboard.service.js:282-329`). "Show my open tasks" (a starter prompt) therefore needs one `list_containers`/`find_container` call and then one `list_tasks` per container. A member in many containers hits the 16-tool-call or 8-model-call cap, and every extra call re-sends about 7–10K tokens of fixed overhead.
- **Proposal:** a read tool `list_my_tasks` with optional `status` (same enum as `list_tasks`), optional `due_before`, `page`, `per_page`. It returns tasks assigned to the caller across all containers, each with `container_id`, `container_name`, `title`, `status`, `due_date`. Admins can pass optional `assigned_to` (a member ID from `find_member`).
- **Validation/permission:** caller-scoped by `context.member.id`; only an admin may pass `assigned_to`; workspace filter from context.
- **Example requests:** "What tasks do I still have?", "What's overdue on my plate?", "What does Tola still need to do?" (admin).
- **Risks:** none beyond existing reads. Cap the page at 100.
- **Files:** new handler beside `task-tools`; register in `tool-registry.service.js`; reuse the task query in `task.service.js`.
- **Tests:** member sees only own tasks; member passing `assigned_to` gets FORBIDDEN; workspace isolation; deleted/cancelled excluded by default.

### T-02 `get_contribution_report` (read) — P1, Medium, High impact, Confidence High
- **Current:** `get_ledger_summary(container_id)` and `get_member_contribution_summary(member_id)` take no date or cycle filter (`validators/summary-tools.validator.js`). `list_ledger_entries` has `from`/`to`, but the system prompt forbids the model from computing totals ("never calculate, estimate, round or convert"). So "this month" totals cannot be produced correctly. CORE_COVERAGE.md itself lists "service-calculated monthly summaries" as not done.
- **Proposal:** one read tool that returns **server-computed** numbers: `scope` (`workspace` | `container` | `member`), `container_id?`, `member_id?`, `from?`, `to?` (or `period: this_month|last_month|this_cycle`), returning totals by status (confirmed, pending, disputed), expected vs received, outstanding and carried-forward, per-currency, with the period echoed back. Members may only query `scope=member` for themselves.
- **Why:** this is the single most requested organizer question ("how much have we collected?") and the one place where the model must never do math.
- **Risks:** multi-currency. Return per-currency buckets and never convert (match the existing prompt rule).
- **Files:** a new query in `ledger.service.js` or `dashboard.service.js`; register as a read tool; update the prompt section that says which tool answers totals.
- **Tests:** period boundaries in the workspace timezone, reversed/corrected entries, multi-currency, member isolation.

### T-03 `update_task_details` (write, tier 3, admin) — P1, Small, Medium, Confidence High
- **Current:** the route `PATCH /tasks/:taskId` lets admins edit `title, description, assigned_to, due_date, status, sort_order, completion_note` (`task.service.js:309-316`). The agent's `update_task` exposes only `status` and `completion_note`. "Move the venue task's deadline to Friday" or "rename that task" cannot be done.
- **Proposal:** `update_task_details(title?, description?, due_date?)` with a `selected_task` target, reusing the `update_task` target flow. Keep assignee changes in `reassign_task` and status in `override_task_status`.
- **Validation:** at least one field; `due_date` validated like `create_task`; omitted means unchanged (distinguish from explicit `null` for clearing a due date).
- **Preview:** before/after values on the card (tier 3 already shows these).
- **Tests:** stale-task conflict (the service already takes `expectedTask`), non-admin denied, no-op rejected.

### T-04 `add_participants_from_group` (write, tier 3, admin) — P1, Medium, High, Confidence High
- **Current:** `POST /containers/:id/participants/from-group` exists (`participant.service.js:522`). The agent can add members one by one or via `add_participants_batch` (a `participants` list built from `member_query`, a comma-separated names string capped at 400 characters in `select_target`). A group of 30 cannot be added by name.
- **Proposal:** targets: container plus group (new compound purpose like `add_participants`). Params: `money_enabled?`, `tasks_enabled?` (same defaults as the route: false). The card lists the group name, member count and how many are already participants (skipped).
- **Example:** "Add the choir group to the Christmas concert with contributions on."
- **Risk:** a large fan-out. Show the count in the preview and cap it at the service's existing limits.
- **Tests:** inactive/deleted members excluded, duplicates skipped, container and group in the same workspace.

### T-05 `announce_to_workspace` (write, tier 3, admin) — P1, Medium, High, Confidence Medium
- **Current:** `POST /workspace/announce` (`title`, `body`, `target_role`, service `announceToWorkspace`, audit `WORKSPACE_ANNOUNCEMENT_SENT`). It is the most natural organizer task ("tell everyone the venue changed") and the agent cannot do it.
- **Proposal:** params `title`, `body`, `target_role?` (`admin|member`, default all as the service defines). The card shows the **exact text and recipient count**, and nothing is sent until approval. The model drafts; the user can say "make it shorter" and get a new card.
- **Risk:** irreversible broadcast and spam. Treat as tier 3 with a recipient count in the preview. Consider tier 4 (typed confirmation) only if the product owner considers a mass notification as sensitive as a deletion (see decisions, section 13). Add a per-workspace daily cap.
- **Tests:** audience correctness, length limits, audit row, no send on reject or expiry.

### T-06 Expenses (`record_expense`) — P2, Medium, Medium, Confidence Medium
- The schema allows `entry_type = 'expense'`. The agent's `create_ledger_entry(amount, currency, payment_method?, note?)` has no type parameter. **I did not verify** whether `ledger.service.createEntry` accepts expenses from members or only admins. Verify before building; if admin-only, add `record_expense` as tier 3 admin with `amount`, `currency`, `note`, container target, and treat proof upload as UI-only.

### T-07 `create_milestone` / `update_milestone` — P2, Small, Low, Confidence Medium
- The agent can `delete_milestone` (tier 4) but cannot create or edit one, which is an odd asymmetry. Routes `POST/PATCH /milestones` exist (admin). Photos stay UI-only. Add only if organizers actually use the timeline (validate first).

### T-08 `restore_container` — P2, Small, Medium, Confidence Medium-High
- `delete_container` is tier 4, and `restoreContainer` exists (`container.service.js:981`), which implies soft deletion. The agent has no undo for its own most destructive container action. Add a tier 3 admin tool with the existing `selected_container_*` pattern, where `find_container` must be able to include deleted containers (new `include_deleted` on the resolver only).

### T-09 `create_public_link` — P2, Medium, Medium, Confidence Medium
- `POST /containers/:id/generate-public-link` exists and `update_container` already exposes `public_show_names`. Because the link is a bearer secret, reuse the existing **one-time reply** mechanism (`ONE_TIME_REPLY` in `proposal.service.js`, used for invite links) so the link never enters model history, receipts or logs.

### T-10 `remind_members` — P2, Large, High, Confidence Medium
- No manual reminder route exists (reminders are background jobs). "Remind everyone who hasn't paid" is the natural follow-up to any overdue summary. It needs a **new backend capability**: a reminder service function with per-member cooldown, a recipient preview, a daily cap and audit. Do not ship as an agent tool before the service-level rate limiting exists.

### T-11 Smaller asymmetries — P3
- `remove_group_member` (route exists) and `convert_to_recurring` (route exists). Low demand. Add only on request.

### Deliberately NOT exposed (keep)
Workspace settings and deletion, password and account changes, data export, uploads (proofs, photos, avatars), push tokens, audit export. They are either high-blast-radius, need a file picker, or give the agent no advantage over a button.

### Multi-call friction to remove (summary)
- "My tasks" across containers: T-01.
- "This month's total": T-02.
- Add a group: T-04.
- Ambiguous target then "That one." costs **two full model turns** per write (select, then apply). Keep it for safety, but see C-02 (smaller per-call overhead makes this cheap) rather than redesigning selection.

---

## 5. Existing tool review

### 5.1 Method and verdict key
I reviewed every tool's name, tier, role, parameter schema (dumped from the live registries), and description length. I did **not** re-read each domain service body. "Keep" means no change with a meaningful benefit was found. Verdicts: **Keep**, **Desc** (improve description), **Expand** (add parameters), **Combine**, **Replace**, **Remove from agent**.

### 5.2 Read tools

| Tool(s) | Verdict | Reasoning |
|---|---|---|
| `get_my_context` | Keep | Server-run, tiny, whitelisted fields. Good. |
| `find_member/container/tasks/ledger_entries/disputes/group` | Keep | Ranked resolvers (`query`, `limit`; tasks and ledger accept `container_id`). They are the right abstraction for "that event". |
| `list_tasks` | **Combine** with T-01 | Required `container_id` forces N+1 calls. Keep it for the single-container case and add T-01. |
| `get_ledger_summary`, `get_member_contribution_summary` | **Expand** (via T-02) | No period or cycle; the model cannot compute. Either add `from/to` or replace with T-02. |
| `list_ledger_entries` | Keep | Already has `from/to/status/contributor_id`. Good. |
| `get_dashboard`, `get_overdue_summary`, `get_member_engagement` | Keep | Right granularity. Document in the prompt that a member's "overdue for me" comes from `get_dashboard.my_tasks_summary` (counts and `next_due` only). |
| `list_containers`, `get_container`, `list_members`, `get_member`, `list_groups`, `get_group`, `list_cycles`, `list_participants`, `get_target_history`, `get_cycle_targets`, `get_dispute`, `list_disputes`, `list_invites`, `get_audit_log`, `get_timeline`, `get_milestone`, `list_notifications`, `get_unread_count` | Keep, but see C-02 | Individually reasonable. Collectively they are about 27.6 KB of definition for admins. The fix is routing/pruning (C-02), not removing capability. |
| `get_task`, `get_ledger_entry` | Keep | Needed for detail and verification. |

### 5.3 Write tools

| Tool | Tier/Role | Verdict | Reasoning |
|---|---|---|---|
| `mark_notification_read`, `mark_all_notifications_read`, `update_my_profile`, `delete_contact` | 2 member | Keep | Low risk, own data. |
| `update_task` | 2 member | Keep | Member limited to `in_progress/completed` plus note, matching the service rule. |
| `create_task`, `bulk_create_tasks`, `reassign_task`, `admin_confirm_task` | 3 admin | Keep | Assignment comes via target selection, which avoids model-supplied IDs. Add T-03 for edits. |
| `override_task_status`, `delete_task` | 4 admin | Keep | Correctly tier 4. |
| `create_container` | 3 admin | Keep (watch description) | 14 parameters and a 1,704-character description, the longest. It already takes `recurrence_*`, `budget_target`, `event_type*`. The risk is model confusion between events and recurring pools: **Desc**: put the one-line "event vs recurring" rule first. |
| `update_container` | 3 admin | Keep | Exposes 12 fields including `public_show_names`, `carry_forward_unpaid`, `budget_target`. Good coverage. |
| `archive_container`, `complete_container`, `delete_container` | 3/4/4 | Keep + T-08 | Add the restore path. |
| `add_participants`, `add_participants_batch` | 3 admin | **Combine** (low priority) | Two tools with overlapping purpose cost about 1.6 KB per call. A single tool taking a list of 1..N members would remove ambiguity. Only do this alongside T-04 to avoid churn. |
| `update_participant`, `set_target`, `override_cycle`, `remove_participant` | 3/4 | Keep | Financial effects behind tier 4 and typed confirmation. |
| `create_ledger_entry` | 2 member | Keep, **Expand** later (T-06) | Own contributions only, which is appropriately cautious. Consider an optional `paid_on` date (currently none): "I paid on Sunday" is common. **(unverified:** whether the service accepts a backdated `recorded_at`.) |
| `confirm_ledger_entry`, `add_correction`, `delete_ledger_entry`, `delete_proof`, `record_contribution_for_member` | 3/4 | Keep | Financial writes are all server-selected targets, tier 3 or 4, with before/after in audit. |
| `raise_dispute`, `add_dispute_note`, `resolve_dispute` | 4/2/4 | Keep | Reasonable tiers. |
| `create_group`, `update_group`, `add_group_members`, `delete_group` | 3/4 | Keep | |
| `create_invite`, `revoke_invite` | 3/4 | Keep | Invite link returned via one-time reply, never through the model. Good pattern; reuse it (T-09). |
| `create_member`, `update_member`, `delete_member` | 3/4 | Keep | `admin_notes` and `date_of_birth` are sensitive; they are accepted as parameters, so they pass through model context and the audit `parameters`. Acceptable, but add to the log-redaction list (B-01). |

### 5.4 Cross-cutting tool design findings
1. **Argument errors are fatal, not correctable** (A-01).
2. **Parameter presence vs null.** Zod `optional()` distinguishes omitted from provided, which is correct. For T-03 define explicit semantics for clearing a field.
3. **Output size.** Results are capped at 64 KB, but history replays them (C-01). Prefer a compact `summary` field plus IDs for list results rather than full rows when the model only needs to answer a question.
4. **Tool descriptions are long** (write tools 300–1,785 characters; `override_cycle` is the longest). They carry rules the server already enforces. Trim anything the server validates anyway; keep only "when to use this vs the neighbor".

---

## 6. Agent intelligence and task-completion improvements

**Overall assessment.** The multi-step design is deliberately conservative: many reads, one write per turn, then a human decision. That is the right shape for a money-handling product and I recommend keeping it. The weaknesses are in recovery and cost, not in planning.

### A-01 Repair loop for invalid tool arguments — P1, Small, High, Confidence High
- **Current:** `parseToolArguments` (`read-loop.service.js:312`, called at 782 and 843) turns any schema failure into `AGENT_INVALID_TOOL_CALL` (HTTP 502, line 309) and the turn ends. The provider adapter does the same for a tool name that was not offered (`chat-completions.provider.js` `normalizeReply`). The turn is not saved, the tokens are already charged, and the UI says "Try rephrasing" (`constants/agent.ts`), which blames the user for a model formatting mistake. Free-tier models produce occasional malformed arguments, so this will be a routine failure mode, not a rare one.
- **Change:** for **read** calls and for write-call argument errors, append a tool message `{kind:'untrusted_tool_result', data:{error:'invalid_arguments', issues:[{path,message}]}}` (paths and messages only, no echoed values) and let the loop continue. Allow at most **one repair per tool call and two per turn**; after that fail as today. Keep the hard failure for unoffered tool names and for a write call that is not the sole tool call.
- **Files:** `read-loop.service.js` (the three parse sites), `chat-completions.provider.js` (`normalizeReply` unoffered-tool branch).
- **Trade-off:** one extra model call on a failing turn, which is cheaper than losing the turn.
- **Tests:** model returns bad args then good args (turn succeeds, 2 calls); bad twice (fails with the existing code); error payload contains no user text.

### A-02 Graceful wrap-up at the limits — P1, Small, Medium, Confidence High
- **Current:** reaching 8 model calls or 16 tool calls throws `AGENT_STEP_LIMIT` / `AGENT_TOOL_LIMIT` (`read-loop.service.js:769,772`), discarding everything the model learned. UI: "That took too many steps."
- **Change:** when one call remains, send the last request with no tools (`tools: []`) and a short system line: "Answer now with what you have; say what you could not check." Store the turn normally. Keep the error only if that final call fails.
- **Tests:** a loop that never stops calling tools ends with a text answer and `modelCalls === 8`.

### A-03 Run independent reads in parallel — P2, Small, Low, Confidence Medium
- **Current:** `for (const call of calls) await step('read', ...)` (`read-loop.service.js:1077`). When a model emits several reads at once, they run sequentially. Use `Promise.all` for tier 0–1 calls only, keeping result order and the existing 16-call cap. Latency benefit only; no cost benefit.

### A-04 Overall turn deadline — P2, Small, Medium, Confidence Medium
- **Current (unverified):** I found per-call timeouts (30 s, per provider) and the 8-call cap, but no wall-clock cap for a whole turn. Worst case is about 8 calls × 30 s × 2 providers. The client gives up after 45 s of silence, but the server may continue working and spending budget after the user has left.
- **Change:** a turn `AbortSignal` (for example 90 s, tune from logs) combined with the request-close signal that already exists, so abandoned or slow turns stop spending tokens.

### A-05 Refresh an expired card without a new model turn — P2, Medium, Medium, Confidence Medium
- **Current:** cards expire after 15 minutes (`PROPOSAL_LIMITS.expiryMs`); the record is retained 7 days. The user must re-ask, which costs a full turn plus possibly a selection round trip.
- **Change:** `POST /proposals/:id/refresh` that re-runs `domain.createProposalDraft` from the stored record (re-validating live state) and returns a new card. **(unverified:** whether the stored record keeps the original selection, since `proposal` holds parameters and before/after; if not, store the selection in the record.) This matters for organizers who get a call before approving.

### Understanding and conversation quality (what I could and could not verify)
- **Follow-ups and references** ("that one", "the same for Ada") rely on 12 replayed turns. Works within a session; after 12 turns older context is evicted by whole turns. That is acceptable, but see C-01, which lets you keep *more* turns cheaply.
- **Clarification:** disambiguation is handled by server-built candidate cards, not by free-text questions. That is better than model clarification for accuracy. For a tier 2 action such as `add_dispute_note` or `mark_notification_read`, a `single_match` still produces a candidate card (`target-resolution.service.js:379,449,488`). **Check whether this is intentional for low-risk tiers;** auto-selecting a single strong match for tier 2 would remove a round trip. Keep it for money and delete actions.
- **Changing their mind:** a pending card can be rejected, and the user can send a new message. Fine.
- **Truthfulness:** deterministic post-proposal text and receipts are strong. The prompt's "never calculate" rule is good, but it is only as good as the tools that supply totals (T-02).
- **Context isolation between groups/workspaces:** conversations are keyed by workspace and member in the store, and the role is part of the key. I found no cross-workspace leak path.

### C-01 Compact the replayed history — P1, Medium, High, Confidence High (design), Medium (savings size)
- **Current:** every saved turn keeps its complete tool exchange. `historySchema` (`conversation.validator.js`) allows 12 turns and 192 KB, and each tool result may be up to 64 KB. Every model call in later turns re-sends all of it. The prompt tells the model that earlier turns help interpret follow-ups and are **not** current workspace facts, so the model is expected to re-read data anyway. Old tool results are paid for and then not trusted.
- **Change:** at commit time (or at replay time, which needs no migration), keep for each past turn: the user text, the final assistant text, and **any proposal exchange** (needed by `extractProposalReferences` to refresh receipts, `proposal-history.service.js`). Replace other tool results with a stub that still satisfies the envelope check: `{"kind":"untrusted_tool_result","data":"omitted"}`. `turnSchema` requires at least 4 messages and a tool exchange per turn, so either keep stubbed exchanges (no schema change) or relax `min(4)` with a version flag.
- **Also drop** the repeated per-turn `get_my_context` exchange from replayed turns (it is re-run every turn).
- **Effect:** the per-call prompt in a long conversation shrinks from "tools + up to 12 turns of raw results" to "tools + short text". Because the budget is token-based, this is the largest cost lever after C-02. Savings depend on result sizes, which I could not measure offline; log `requestBytes` (already traced) before and after.
- **Tests:** history validates after compaction; proposal receipts still refresh; a follow-up "do the same for Ada" still works from text alone; a turn with a stubbed result never leaks stale numbers into an answer.

### C-02 Trim fixed per-call overhead — P1, Medium, High, Confidence High (measured), Medium (target)
- **Measured:** admin baseline about 33.7 KB tools plus 6.6 KB prompt per model call; worst case with every write tool offered is about 79 KB tools plus 44 KB prompt.
- **Changes, in order of safety:**
  1. Run the measurement script (section 8.4) to rank tools by serialized size, then shorten the top 10 descriptions to "when to use / when not to". Remove rules the server already enforces with a validator.
  2. Merge `add_participants` and `add_participants_batch` (see 5.3) and keep read tool descriptions to one sentence.
  3. Keep the tool list **stable per role** so that any provider-side prefix caching can apply (**unverified** for the configured models; check provider docs before relying on it).
- **Do not** add an intent-classifier or tool-router unless step 1 is insufficient; routing adds a failure mode (the model cannot call a tool it was not shown).
- **Target (a suggestion, not a provider fact):** admin baseline at or below about 25 KB.

---

## 7. Frontend and user experience

I reviewed `Composer`, `EmptyConversation`, `SelectionCard`, `StepList`, `agentTurnStore`, `agentStream.service`, `constants/agent.ts` and the routes in full, and skimmed the rest. I did not test on devices.

### What is already good (keep)
- **Mobile composer:** 44 px send target, 16 px text (avoids iOS zoom), Enter inserts a newline on coarse pointers, safe-area padding, multi-line growth capped at 8 lines, Escape stops on desktop.
- **Resilience:** a reply keeps streaming while the user navigates (`agentTurnStore`), interrupted sends are recovered from an outbound queue, and a stop or interrupt reconciles against the saved turn so users do not get duplicates.
- **States:** distinct "stopped", "interrupted", "busy", "unavailable", "offline" copy, each with a concrete action (retry, edit, reload). "Couldn't confirm whether this finished. Check the record in Kith" is exactly right for an indeterminate write.
- **Selection card:** radio-group semantics, arrow-key navigation, 44 px rows, a clear "more matches exist" line.
- **Steps:** a quiet collapsible line ("Used N steps") rather than a log dump, with accessible labels.

### F-01 Send `viewed_container_id` and add entry points — P1, Medium, High, Confidence High
- **Current:** the backend accepts `viewed_container_id` and resolves it via `getViewedContainerContext` (`read-tools.service.js`), but `grep -rn viewed_container frontend/src` returns nothing. `buildChatRequest` sends only `message`, `conversation_id`, `client_turn_id` and one `selected_*` field. The only entry is the sidebar item `/app/assistant`.
- **Result:** "add Ada to this event" or "who hasn't paid here?" cannot use the page the user is on, and the user must name the event, which the resolver then has to match.
- **Change:** (1) add `viewed_container_id?: string` to `ChatRequest` (`types/agent.ts`) and `buildChatRequest`; (2) add an "Ask the assistant" button on the container page header that navigates to `/app/assistant?container=<id>` and shows a removable chip ("About: Christmas Concert"); (3) pre-fill 3 container-specific suggestions (who hasn't paid, open tasks, summary). A chip that the user can remove keeps the context explicit and avoids surprising scope.
- **Security:** the ID is read-only viewport metadata that never selects a write target (documented in `read-turn.validator.js`), and the server re-validates workspace membership. No new risk.
- **Tests:** frontend sends the field only when the chip is present; backend rejects a container from another workspace.

### F-02 Honest, role-aware empty state — P1, Small, Medium, Confidence High
- **Current:** copy says "Ask about tasks, contributions or members. Changes always wait for your approval." Only four read-style prompts for members and one extra for admins. Nothing hints that the assistant can record a contribution, create a task, add participants, or raise a dispute. Discoverability of the write capability, the product's best feature, is close to zero.
- **Change:** show 6 role-aware prompts, mixing read and write, each verified to work end to end. Suggested set:
  - Member: "What do I still owe?", "I paid 5,000 for the Christmas event", "Mark my notifications as read", "Which tasks are assigned to me?" (after T-01).
  - Admin additionally: "Who hasn't paid this cycle?", "Add a task: book the venue, due Friday", "Add Tola and Ada to the choir event".
- Replace the single line of copy with one sentence on what it can do and one on approvals.

### F-03 Starter prompts the tools cannot answer — P1, Small, Medium, Confidence High
- "Summarize my contributions this month": no period-aware summary exists (T-02). "Show my open tasks": N+1 calls (T-01). "What's overdue for me this week?": for members only counts and `next_due` are available, with no "this week" filter. Until T-01/T-02 ship, replace these with prompts that map to one existing tool (for example `get_dashboard`). A starter prompt that produces a weak first answer costs more trust than having no prompt.

### F-04 Usage visibility — P2, Medium, Medium, Confidence High (gap), Medium (design)
- **Current:** a user learns about the allowance only after exhaustion ("Your workspace has used today's assistant allowance. It resets in about 5 hours."), and `Composer` disables sending. There is no remaining indicator, no warning, and members cannot see who used the allowance.
- **Change:** return `usage: {used_pct, resets_at}` on `done` events (or a tiny `GET /agent/usage`) and show a quiet note at 80% ("Most of today's workspace allowance is used"). Show the reset as a clock time ("resets at 1:00 AM") as well as a duration; the window is UTC midnight, which is 01:00 in Nigeria.

### F-05 Smaller observations
- **No cancel for an approved action** (by design: approval executes). Fine. The card clarity matters most: tier 3/4 cards show before/after (`ProposalChanges`); I did not review every presenter (`presenters.ts` is 662 lines), so spot-check money cards for currency and sign clarity.
- **History on mobile:** a `HistorySheet` exists. Good.
- **Selection round trip:** after tapping a candidate the user's bubble shows the label, while the actual sent text is "That one." Good (`selectionDisplay`).
- **Accessibility:** a `LiveAnnouncer` and `sr-only` step labels are present. Good.

---

## 8. Usage limits, cost management and fairness

### 8.1 What is metered (verified)
- **Unit:** estimated then actual **tokens per model call**, per **workspace**, per **UTC day** (`budget.service.js`, `chat.service.js:67`, default 2,000,000, env `AGENT_WORKSPACE_TOKEN_LIMIT`).
- **Not metered:** messages, tool calls, users. Tool calls are not charged separately; the cost of a tool call appears indirectly as the next model call's larger prompt.
- **Atomic:** yes. Redis Lua scripts reserve and settle, with a stale-window check against Redis time, so concurrent requests cannot oversubscribe.
- **Shared across sessions/devices:** yes, because the key is the workspace.
- **Per-user rate limit:** 20 chat requests/minute/user (`agentLimiter`), separate from the budget. Approvals and history calls are outside the model budget (they never call the model).
- **Exhaustion behavior:** `AGENT_BUDGET_EXHAUSTED` with `retryAfter`; the UI explains and shows a countdown. Because every write requires a separate approval, **exhaustion in the middle of a turn can never leave a half-applied change**; only the turn's reads are lost. Approve and reject keep working when the allowance is exhausted.

### 8.2 Problems

**U-01 Provider failures permanently consume budget — P1, Small, High, Confidence High**
- `settle` with unknown usage returns `held` and keeps the reservation charged (`budget-scripts.js:62`: "Unknown usage keeps its reservation"). `chat-completions.provider.js` settles in `finally` with `usage = null` whenever a call fails before usage is known (HTTP 429, 5xx, timeout, abort). Nothing later reconciles it, and `fallback.provider.js` says explicitly that the retry reserves again.
- A single admin-turn reservation is about `40 KB/3 + 2048` ≈ 15.5K tokens. About 130 failed attempts consume a 2M allowance. Free-tier Gemini 429s are exactly the situation where this accumulates, and the user gets nothing.
- **Change:** add a `RELEASE` script and call it when the failure proves the provider did no work: HTTP 429, other non-2xx responses, connection errors, and timeouts before the first streamed byte. It sets `used -= pending` and marks the field settled with `s:0` (idempotent). Keep the hold when a stream had started and usage is unknown (cost is plausible), and consider charging a fixed estimate there instead of the full reservation.
- **Tests:** 429 releases the hold; double-release is idempotent; a fallback chain (Gemini 429, then Mistral success) charges once; timeout after partial stream keeps the hold.

**U-02 One member can consume the whole workspace — P1, Medium, Medium, Confidence High**
- The key has no member component (`agentBudgetKey(workspaceId, period, windowStart)`). In a group where all organizers share one allowance, one heavy user (or a runaway client within 20 req/min) can lock everyone out until UTC midnight.
- **Change:** a second counter per `(workspace, member, window)` with a cap expressed as a **share of the workspace allowance**, not an absolute number (start around 50% and tune), checked in the same Lua reserve call so it stays atomic. Show members "your share" in F-04.

**U-03 No global ceiling — P1, Small, High, Confidence High**
- Every workspace gets the full `AGENT_WORKSPACE_TOKEN_LIMIT`. Free-tier provider quotas are global and per project; N workspaces multiply demand. I did not verify whether workspace creation is rate limited **(unverified)**.
- **Change:** a global daily and per-minute token counter in Redis, checked first, with a clear message ("The assistant is at capacity, try again later") that is distinct from "your workspace used its allowance". This also gives you a kill switch.

**U-04 Admission check — P2, Small, Medium**
- A turn that starts with only a few thousand tokens left will fail on the second call after doing reads. Check remaining allowance at turn start (a single `HGET`) against a configurable minimum (for example one typical turn, measured), and refuse up front with the reset time instead of failing midway.

**U-05 Fail-open on Redis outage — P2, Small, Low**
- `budget.service.js` returns `null` on any Redis problem and the call proceeds unmetered; `agentLimiter` also falls back (`fallbackOnError`). That is a defensible availability choice for a free provider, since proposals need Redis anyway and writes will not work. Add a per-process in-memory token counter as a circuit breaker so an outage cannot become unlimited use.

**Failed turns are charged (by design).** Charging real tokens matches real provider consumption, which is fair for an allowance. After A-01 and U-01, wasted tokens shrink. Do not add refund logic beyond U-01.

**UTC reset.** Acceptable; just display it in clock time (F-04). Rolling windows add complexity for little benefit here.

### 8.3 Model comparison

| Model | UX | Cost control | Abuse | Complexity | Verdict |
|---|---|---|---|---|---|
| Daily message count | Simple but unfair (a 1-call and an 8-call turn cost the same) | Poor | OK | Low | No |
| Daily tokens per workspace (current) | Fair to cost, opaque to users | Good | Weak vs one user | Low | **Keep as base** |
| Tokens + per-member share | Fair inside a team | Good | Good | Low-Medium | **Add (U-02)** |
| Rolling window | Smooth | Good | Good | Medium | Not worth it |
| Weighted by complexity | Precise | Good | Good | High | No (tokens already weight by complexity) |
| Separate lightweight/expensive pools | Complex to explain | Good | Good | Medium | No |
| Graceful degradation | Best UX | n/a | n/a | Low | **Add** (see below) |

### 8.4 Recommended initial usage policy
1. **Keep** the daily per-workspace token budget (it is already atomic and cost-aligned).
2. **Fix** provider-failure leakage (U-01) *before* choosing numbers; otherwise any measurement is polluted.
3. **Add** a per-member share (U-02) and a global ceiling (U-03).
4. **Soft warning** at 80% (F-04); **admission check** (U-04).
5. **Degrade gracefully:** when exhausted, keep approvals, history and card status working (already true), keep conversations readable, and offer plain UI links ("Open overdue list") in the exhaustion message. Do not queue turns for later.
6. **Numbers:** keep 2,000,000 tokens/day/workspace as the starting value. Rough estimate: an admin turn of 2 model calls is about 21–27K tokens at baseline (before history), so about 75–95 simple turns per workspace per day; member turns are cheaper (about 13–18K). History growth lowers that until C-01 ships. **What must be measured before tuning any number:** (a) p50/p90 total tokens per turn by role from the existing `Agent <provider> chat completed` and `Agent token reservation reconciled` log lines (`usage`, `requestBytes`, `chargedTokens`); (b) the share of calls that fail without usage; (c) the real free-tier limits of the configured Gemini and Mistral models, which I did not look up and will not guess; (d) active admins per workspace.

Measurement helper (read-only, run from `backend/` with dummy env as I did):
`SUPABASE_URL=http://localhost:1 SUPABASE_SERVICE_ROLE_KEY=x SUPABASE_ANON_KEY=x node -e "…serializeToolDefinitions…"` over `tr.getAvailableTools(ctx)` and `reg.definitions`, printing `JSON.stringify(def).length` per tool.

---

## 9. Voice input evaluation

**Verdict: worth a small experiment, not a feature program. Recommend P2.**

**Why it could matter.** Organizers are often on phones, between tasks, and typing amounts and names on a mobile keyboard is slow. The assistant's commands are short and transactional ("Tola paid ten thousand for the choir fund"), which suit dictation. Users less comfortable typing in English benefit most. The approval card is a strong safety net: every amount is shown for approval before anything changes, so a mis-transcribed number is caught before it matters.

**Recommended flow (matches your sketch):** tap mic, speak, transcript appears **in the composer**, user can edit, user presses send. **Never auto-send** a transcript.

**Options compared**

| Option | Pros | Cons |
|---|---|---|
| Browser Web Speech API (`SpeechRecognition`) | Zero backend, zero cost to Kith, fast to prototype | Support varies (not available on all browsers; behavior differs on iOS Safari **(unverified for your target devices)**). Many implementations stream audio to a vendor's servers, so it is not private. Accent and Nigerian English accuracy are not under your control. Needs HTTPS and mic permission. |
| Record in browser (`MediaRecorder`), upload to a server STT endpoint, return text | Consistent across browsers; can pick a model with better accent handling; you control retention | New endpoint, upload size/duration limits, cost, latency, privacy disclosure, rate limiting |
| Send raw audio to the agent's model | None of note | Loses the review step, multiplies tokens, ties tool-calling reliability to audio support, hides what was understood. **Not recommended.** |
| Real-time voice conversation | n/a | Not justified (you asked to avoid it) |

**Recommendation.** Phase 0: ask 5–10 organizers whether they would use it, and check how many sessions are on mobile (you have no data in the repo). Phase 1: a feature-flagged mic button using the Web Speech API where available, hidden elsewhere, with a one-line privacy note. Measure how often users edit the transcript. Phase 2 only if edits are frequent: a server transcription endpoint.

**If you build Phase 2:** cap audio to about 30–60 seconds and a few MB; reject non-audio types; rate-limit per user (separate from chat); do not store audio (process in memory, discard); do not log transcripts at `info` (see B-01); count transcription in the usage budget or a separate small pool; require explicit mic consent in the UI; return text only. **Provider choice and limits:** the Groq provider code is already in the repo, but I did not verify its speech-to-text availability or free-tier limits, so evaluate that before assuming it. Test with real Nigerian English, Pidgin-flavored phrases, and spoken amounts ("fifty k", "ten thousand naira") before committing; amount and name recognition are the failure modes that matter.

**Accessibility.** Voice helps users with motor difficulty, but the mic button must have a text label, a visible recording state (not color alone), and a keyboard path; screen readers need a live announcement ("Recording", "Transcript ready").

---

## 10. Backend architecture and reliability

### 10.1 Scenario walk-through (what the code does today)

| Scenario | Current behavior | Assessment |
|---|---|---|
| Two instructions at once in the **same** conversation | Postgres lease (10 min) in `agent_conversation_acquire`; second gets `409 AGENT_CONVERSATION_BUSY`; client shows "A reply is being written" and polls | Good |
| Two instructions in **different** conversations | Allowed; the Redis budget Lua is atomic; the frontend allows one live turn per tab | Good |
| Model repeats a read call | No de-duplication; each repeat costs a model call and tool call against the 8/16 caps | Minor (A-03 context) |
| Model proposes the same write twice (two turns) | No duplicate detection in the generic proposal layer (`proposal.service.js`); each card is independent and approvable | **Gap for money (B-03)** |
| Tool succeeds, reply to model fails | Reads only; the turn fails and is not saved; writes cannot happen in a tool call | Good |
| Write executes, then the request times out | `executing` is never reclaimable; the UI says to check the record | Good, conservative. Optional reconciliation, B-04 |
| Participant removed while a card is pending | `revalidateProposal` at approval returns `AGENT_PROPOSAL_STALE`, and the card is marked failed | Good |
| Permissions change mid-conversation | `assertCurrentActor` on every proposal action; a role change resets model history | Good |
| Invalid/incomplete model arguments | Turn fails with 502 | **A-01** |
| Provider fails midway | Fallback only if no text streamed; otherwise error; turn not saved | Fine; but budget leak **U-01** |
| Redis down | Budget unmetered, rate limiter falls back, proposals unavailable (writes fail closed) | Defensible; add breaker (U-05) |
| Partial multi-step | One write per turn, so there is no partial multi-write state. Multi-intent requests need several turns and approvals | Safe, but UX heavy (P-03) |

### B-01 Stop logging full read results — **P0**, Small, High, Confidence High
- **Evidence:** `tool-registry.service.js:358-360`: `logger.info('Agent read tool completed', { ...trace, result, ... })` and `trace.parameters = parsed.data`. The logger is winston Console JSON in production (`utils/logger.js`) with no redaction. `result` can hold member names, contribution amounts, notes, dispute text and (for admins) `admin_notes` or birth dates, up to 64 KB per call, at `info`. Those logs usually go to a third-party log service.
- **Change:** log `{tool, outcome, durationMs, resultBytes, itemCount}` and parameter **keys** only (IDs are fine). If you want a debug mode, gate full payloads behind `LOG_LEVEL=debug` plus an explicit `AGENT_LOG_PAYLOADS=1` that is never set in production.
- **Test:** a unit test that calls `executeReadTool` with a fake handler and asserts the logger meta contains no field from the result. Also grep for other `logger.*` calls that spread tool data (I checked the agent `info` call sites: the others log counts and IDs only).

### B-02 Retention, export and minimization of conversation data — P1, Medium, Medium, Confidence High (gap), Medium (policy)
- **Evidence:** `agent_conversations.model_history` stores tool calls and **full results** (`migrations/001_schema.sql` agent section; `conversation.validator.js`). No purge job references the agent tables (I found no reference outside `src/agent`), and `data-export` is not wired to them. Deletion cascades from workspace, member and user, and users can delete a conversation. Access control itself is good (service-role-only `SECURITY DEFINER` RPCs, `REVOKE ALL`).
- **Change:** (1) C-01 removes most sensitive payloads from storage as a side effect; (2) a background job deleting conversations older than a retention period you choose (decision D-2); (3) include `agent_messages` in the user's data export, or document that it is excluded.

### B-03 Duplicate-payment guard — P1, Small-Medium, High, Confidence Medium
- **Evidence:** `create_ledger_entry` and `record_contribution_for_member` create money records; the generic proposal layer has no idempotency key across cards. A user who re-asks ("I paid 5,000") after a slow reply can end up with two cards and approve both. **(unverified:** domain services may already warn on duplicates.)
- **Change:** in `revalidateProposal` (and when building the card) check for an entry with the same contributor, container, amount and currency within a short window (for example 10 minutes, configurable) and show "A similar entry was recorded at 14:02" on the card; do not block, just make the user confirm knowingly. Tier 4 `record_contribution_for_member` could block unless the admin re-approves.

### B-04 Reconciliation for indeterminate outcomes — P3, Medium, Low
- For the most common write tools, store `proposal_id` in the domain record's audit metadata (the `executed` audit stage already carries it) and let the status endpoint look it up, so `AGENT_PROPOSAL_INDETERMINATE` can resolve itself instead of asking the user to check by hand. Only worthwhile if indeterminate outcomes show up in logs.

### B-05 Third-party data handling — decision D-5
- Prompts and tool results (member names, amounts, disputes) are sent to Gemini and Mistral. I did not review their free-tier terms. Some free tiers allow use of inputs to improve products; **check this before broader rollout** because workspaces may contain other people's financial data. If it is a problem, options are paid tiers with a no-training term, field minimization (send first names and initials), or per-workspace opt-in.

### Other design observations
- **Proposals in Redis** (15 min expiry, 7-day receipts, 16 KB records) is a reasonable choice: short-lived, CAS-protected, scoped by a hash of user, member, workspace and role. A Redis flush loses pending cards and receipts (they show "unavailable"), but the audit table keeps the durable record. Keep.
- **Role in the scope hash** means a promoted or demoted user cannot act on old cards. Keep.
- **History re-validation:** `extractProposalReferences` throws `AGENT_CONVERSATION_UNAVAILABLE` on any anomaly in stored history, while `conversation.service` resets invalid history gracefully. Make these consistent (reset instead of locking the conversation).
- **Maintenance cost:** each new write tool touches a validator, `read-loop.service.js` (a large combined validity check), `target-resolution`, `proposal-registry`, a domain service and the frontend `SELECTED_FIELDS` list. See X-01.

### X-01 Consolidate the `selected_*` plumbing — P3, Large, Low, Confidence Medium
- 40 `selected_*` fields are enumerated in at least three places (`read-turn.validator.js`, `read-loop.service.js`, `frontend/src/constants/agent.ts`), with `TARGET_PURPOSES` in a fourth. This is safe today and tested. **Do not refactor now.** If you add more than about five write tools (T-03, T-04, T-05, T-08, T-09 would be five), introduce one `{purpose → selected_field, selection schema}` table that the validator and loop derive from.

---

## 11. Additional product opportunities

The goal is organizers who finish administrative work faster. Opportunities below reuse existing data.

### P-01 "What needs my attention?" — P2, Medium, High, Confidence Medium
- **Problem:** to see what is stuck, an admin must check overdue members, ledger entries awaiting confirmation, open disputes, tasks awaiting confirmation and unread notifications, which is five or more tool calls today.
- **Proposal:** one admin read tool `get_attention_items` returning server-ranked items with type, subject, age and a `container_id`/`member_id`. The assistant summarizes and offers next actions. Pairs well with P-03 so each item leads to a one-tap action.
- **Needs:** no new data; queries exist in `dashboard.service.js`, ledger, task and dispute services. **Complexity:** Medium. **Value:** High, since it is the "start of day" question.

### P-03 Next-step chips after approval — P2, Medium, High, Confidence Medium
- **Problem:** "Create the event, add these people, set a target" is three turns, three approvals, and name re-resolution each time (a new container must be found again by name).
- **Proposal:** when a card executes, the client already holds `result` (for `create_container` it should include the new `container_id`). Offer chips such as "Add participants", "Add a task", "Set a target" that open a turn with the matching `selected_*` already set to the new container, skipping `select_target`. Keep one write per turn and one approval per write.
- **Needs:** no backend data changes if the executed result already includes the ID **(unverified)**; frontend plus a prompt hint.

### P-04 Batch confirm of pending payments — P3, Medium-Large, Medium, Confidence Low
- Admins confirm entries one at a time (`confirm_ledger_entry`, one per turn). A "confirm all pending entries that have proof for the Christmas event" card with a server-computed count and total could save a lot of effort, but it makes it easy to confirm money in bulk. Validate with admins; if built, tier 4 with the list on the card and an exclusion of any entry in dispute.

### P-02 Announcement and reminder drafting — P3, Small, Medium
- Once T-05 exists, the model can draft the text from container data ("overdue members and the amounts" produced server-side) and the user edits it before approving. Do not add bulk personal reminders before T-10's cooldowns exist.

### Not recommended
A general-purpose chat mode, autonomous background actions, or a planning framework. The current constrained design is the product's strength and a planner would erode it.

---

## 12. Verified issues found during the review (not fixed)

None of these were reproduced against a live system; each is verified from code, with the file and line, and a reproduction recipe for the implementer.

| # | Issue | Evidence | Reproduction recipe | Severity |
|---|---|---|---|---|
| V-1 | Provider failure with unknown usage leaves the reservation charged for the whole window | `budget-scripts.js:62` (`held`); `chat-completions.provider.js` `finally` settles with `usage=null`; `fallback.provider.js` comment "a failed attempt keeps its hold … the retry reserves again" | Unit test with a fake Redis `eval` and a provider stub returning HTTP 429: reserve, fail, then assert `used` returns to 0 (it will not today) | Medium (silent allowance drain) |
| V-2 | Full read-tool results and parameters logged at `info` | `tool-registry.service.js:355-360`; `utils/logger.js` has no redaction | Call `executeReadTool` with a fake handler returning a fake name and capture logger output | Medium (privacy) |
| V-3 | Frontend never sends `viewed_container_id`; the backend feature is unreachable | `grep -rn viewed_container frontend/src` returns nothing; `buildChatRequest` body fields | Search the frontend code or inspect the network payload | Low (missing feature) |
| V-4 | Starter prompts cannot be answered reliably | `STARTER_PROMPTS` in `constants/agent.ts` vs `summary-tools.validator.js` and `task-tools.validator.js` | Ask the assistant "Summarize my contributions this month" in a workspace with entries in two months | Low-Medium (trust) |
| V-5 | One malformed tool call ends the turn with HTTP 502 and the user is told to rephrase | `read-loop.service.js:309-312,782,843`; provider unoffered-tool branch | Provider stub returns a call with a bad argument type | Medium (reliability) |
| V-6 | Step and tool limits discard all work | `read-loop.service.js:769,772` | Stub that always returns a read tool call | Low |
| V-7 | Stored-history anomaly in `extractProposalReferences` throws 503 and can lock a conversation, unlike the graceful reset in `conversation.service` | `proposal-history.service.js` vs `conversation.service.js` | Corrupt `model_history` for a conversation and send a message | Low |

### 12.2 Classification of all recommendations

1. **Verified by code evidence:** B-01, U-01, A-01, A-02, A-03, C-01 (design), C-02 (measured size), T-01, T-02, T-03, T-04, T-05, T-08 (route and service exist), F-01, F-02, F-03, U-02, U-03, B-02, V-1…V-7.
2. **Strong product or technical reasoning, needs a small verification first:** T-06 (does the ledger service accept expenses from members?), T-07, T-09, A-04, A-05 (does the stored record keep the selection?), B-03 (do domain services already warn?), U-04, U-05, F-04, P-01, P-03 (does `create_container`'s result carry the ID?).
3. **Experimental, needs user validation:** V-01 voice, P-04 batch confirm, T-10 reminders, T-07 milestones, the auto-select for tier-2 `single_match`.
4. **Needs your decision:** section 13.

---

## 13. Product decisions needing your input

| # | Decision | My recommendation |
|---|---|---|
| D-1 | Should announcements be tier 3 (card) or tier 4 (typed confirmation)? | Tier 3 with the recipient count shown, plus a daily cap. Tier 4 if mass notifications are considered sensitive. |
| D-2 | How long should assistant conversations be retained? | Pick a period (for example 90 days) and make it configurable. Deleting by the user must stay immediate. |
| D-3 | What share of the workspace allowance can one member use? | Start near half, tune after measurement. |
| D-4 | What can members ask the agent about **other** members' contributions and balances? | Mirror exactly what the normal UI shows to members. I did not verify the per-tool rules for members in `list_ledger_entries`, `get_member` and `get_member_contribution_summary`; confirm they match the UI. |
| D-5 | Are Gemini and Mistral free-tier data terms acceptable for member financial data? | Read the terms. Consider paid tiers or minimization if inputs can be used for training. |
| D-6 | Voice: run Phase 0 and Phase 1, or defer? | Run the cheap Web Speech experiment behind a flag after the first batch. |
| D-7 | Should `single_match` for tier 2 actions skip the candidate card? | Yes for notifications and dispute notes; no for anything involving money or deletion. |
| D-8 | Expenses: who may record them through the agent? | Decide after reading the ledger service rules. Default admin-only. |
| D-9 | Do you want per-member usage shown to admins? | Show only the member's own share by default, to avoid surveillance feelings. |

---

## 14. Prioritized implementation roadmap

**Phase A — before wider rollout (about 1 week of focused work)**
1. B-01 log redaction (P0).
2. U-01 refund on provider failure; then start measuring real tokens per turn.
3. A-01 repair loop, A-02 graceful wrap-up.
4. F-02, F-03 honest empty state and prompts (copy-only, no backend).

**Phase B — cost and fairness**
5. C-01 history compaction, C-02 overhead trimming (measure before and after using `requestBytes` and `usage`).
6. U-03 global ceiling, U-02 per-member share, U-04 admission check.
7. B-02 retention, B-03 duplicate-payment guard.

**Phase C — capability**
8. T-01 `list_my_tasks`, T-02 `get_contribution_report` (this unlocks the better starter prompts).
9. T-03 `update_task_details`, T-04 `add_participants_from_group`, T-05 `announce_to_workspace`.
10. F-01 `viewed_container_id` and entry points; F-04 usage indicator.

**Phase D — polish and experiments**
11. P-01 attention list, P-03 next-step chips, A-05 card refresh, A-03, A-04, T-08, T-09, T-06, T-07.
12. V-01 voice experiment, P-04, T-10 (after backend reminder limits exist).

Dependencies: T-02 before the monthly starter prompt; U-01 before choosing numeric limits; C-01 before raising history length; P-03 depends on `create_container` returning the new ID; T-05 benefits from the usage cap and logging fixes being in place.

Testing per item is listed above. For every new write tool also add: target-isolation test (another workspace's ID), role test (member denied), stale-record test, approval re-validation test, audit-row test, and a prompt-injection test (record text that tries to instruct the model; the `untrusted_tool_result` envelope should keep it inert).

---

## 15. Recommended first batch

Smallest set with the largest effect, in order:
1. **B-01** (one function, removes a privacy exposure).
2. **U-01** (one Lua script and one call site; stops silent allowance loss).
3. **A-01 + A-02** (loop behavior; turns that used to fail now finish).
4. **F-02 + F-03** (copy and constants; removes broken first impressions).
5. **C-01** (the biggest token lever; gate behind a flag and compare `requestBytes`).
6. **T-01** (turns a common 5–10 call chain into one call).

---

## 16. Things that should NOT be changed

- **The propose, approve, execute model and tier system.** It is the main reason this is safe to offer for money. Do not let the model execute writes, and do not add "auto-approve" tiers.
- **Server-built target selection** (`select_target`, `selected_*`). Model-supplied IDs would reintroduce the exact risk this avoids.
- **One write per turn and the deterministic post-proposal message.** It prevents the model from describing outcomes that did not happen.
- **The conversation lease and `client_turn_id` replay, the CAS proposal store, "executing is never reclaimed", and the typed tier 4 confirmation.**
- **The `untrusted_tool_result` envelope and stored-history re-validation.**
- **The Redis Lua reserve/settle design.** Fix the failure path (U-01); do not replace the mechanism with a queue or a new service.
- **Daily token budgets** (no need for rolling windows or complexity-weighted units).
- **The provider fallback chain** (just fix the accounting).
- **The frontend turn store, outbound queue, watchdog and error copy.** They are carefully built; only add what is listed above.
- **UI-only operations** listed in section 4 (workspace deletion, settings, uploads, exports, account changes).
- **A planner/agent framework, a message queue, or a separate service.** Nothing in this review shows the current architecture needs one.
