# Agent action proposals

The available agent writes are Tier 2 `mark_notification_read`,
`mark_all_notifications_read`, `update_my_profile`, `delete_contact`, `update_task`,
and `create_ledger_entry` for a self contribution.
Admins can also request Tier 3 `confirm_ledger_entry` for an explicitly selected
eligible contribution, with a full before/after approval card.
An admin's explicit `selected_task_confirmation` enables Tier 3
`admin_confirm_task` for a completed, unconfirmed task, including uploaded proofs.
Tier 3 `create_container` creates a new event through a full approval card and
requires no existing entity selection.
Tier 3 `create_member` creates an ordinary member record or a proxy managed by
the requesting admin, also through a full card without an existing selection.
An admin's explicit `selected_participant_addition` member/event pair enables
Tier 3 `add_participants` for one eligible non-proxy workspace member.
An admin's explicit `selected_task_creation` container and optional assignee
enables Tier 3 `create_task` for one new pending task.
The caller's explicit `selected_dispute_entry` enables Tier 4 `raise_dispute`
for their own confirmed base-currency contribution, through a full card,
separate approval and a distinct typed confirmation request.
An admin's explicit `selected_dispute_resolution` enables Tier 4
`resolve_dispute` for one eligible owner-raised dispute, using the same
separate approval and typed-confirmation controls.
Notification actions are scoped to the caller in the current workspace.
Task progress changes are scoped to the caller's own assignment in that workspace.
Self contributions are scoped to their own money-enabled participation in an
active event container and always remain pending for admin review.
Profile and contact changes affect the authenticated user's Kith account
across all workspaces. The backend requires a proposal and a separate
approval request. Chat text and model tool calls
cannot execute any write. Other writes remain unavailable.

## Select and propose

After the user explicitly selects a notification in their workspace inbox,
send its ID with the chat message:

```json
{
  "message": "Mark the selected notification as read.",
  "selected_notification_id": "<notification-uuid>",
  "conversation_id": null
}
```

Use the existing authenticated `POST /v1/workspaces/:workspaceId/agent/chat`.
The server rereads active membership and the notification. Another recipient's
notification, another workspace's notification and missing notifications return
the same not-found response. An already-read selection is rejected. Fresh
membership checks reject role changes, removed memberships and deleted
workspaces even if the HTTP membership cache is stale.

Only this selected request offers `mark_notification_read` to the model. Its
arguments must be `{}`: the model cannot choose or change an ID. A UUID in
chat text is not a selection, and selection is never inherited from history.
Until a general selection flow exists, clients must obtain explicit selection
separately; the backend does not guess from titles or partial lists.

`mark_all_notifications_read` is offered on authenticated chat turns without
a client-supplied target. It may be called only when the user explicitly asks
to mark all current unread notifications read, and its arguments must also be
`{}`. When the card is created, the server snapshots up to 100 exact unread
notification IDs. The model cannot provide or amend that set. Notifications
created afterward are not part of the proposal and stay unread. An empty set
or a set larger than 100 is rejected without creating a proposal; the normal
notification inbox remains available for larger bulk actions.

When requested by the model, the server reads the required current state,
persists and audits a proposal, then ends the turn. A proposal tool call must
appear alone, not in a batch of reads or proposals. Chat can also return a
normal text reply without proposing anything.

The response's existing `data` object gains `proposal`:

```json
{
  "id": "<proposal-uuid>",
  "tool": "mark_notification_read",
  "tier": 2,
  "summary": "Mark the selected notification as read.",
  "parameters": { "notification_id": "<notification-uuid>" },
  "before": {
    "id": "<notification-uuid>",
    "type": "task.assigned",
    "title": "Your task is ready",
    "is_read": false,
    "read_at": null,
    "created_at": "2026-11-09T12:00:00.000Z"
  },
  "after": { "is_read": true },
  "expires_at": "<server-generated-ISO-timestamp>"
}
```

The title is untrusted display text. Summary and before/after fields come from
server code and domain reads, not model prose. Notification bodies, delivery
data, recipient IDs and audit request metadata are excluded from the card.
For SSE, the card appears in `done.data.proposal`, after conversation storage
when requested. A partial stream is neither a proposal receipt nor approval.
Frontend selection and approval controls are not part of this backend change.

A mark-all card instead contains the server-selected IDs and exact count:

```json
{
  "id": "<proposal-uuid>",
  "tool": "mark_all_notifications_read",
  "tier": 2,
  "summary": "Mark 2 currently unread notifications as read.",
  "parameters": { "notification_ids": ["<uuid-1>", "<uuid-2>"] },
  "before": { "unread_count": 2 },
  "after": { "unread_count": 0 },
  "expires_at": "<server-generated-ISO-timestamp>"
}
```

## Event container creation

An admin requests a new event through the existing chat input:

```json
{
  "message": "Create an event called Family groceries on 2026-12-01 with money and task tracking.",
  "conversation_id": null
}
```

`create_container` is offered to admins without an entity selection. Only a
requested draft reads fresh workspace/admin state and pins it in the card.
Its strict model arguments are `name` plus optional `subtitle`, `description`,
`event_date`, `event_type`, `event_type_category`, `enable_money` and
`enable_tasks`. Names use the existing 2–100 character limit; subtitle,
description and event type limits are 200, 2,000 and 80 characters. Text is
trimmed, and omitted/empty optional text becomes null. NUL and unpaired Unicode
surrogates are rejected before database access; valid emoji pairs are allowed.
Dates must be explicit valid `YYYY-MM-DD` calendar dates. Relative or ambiguous
dates require clarification. Tracking flags default to false and category to
`other`; only requested values should be supplied.

This section covers active event containers; recurring pools are covered in
[Recurring pool creation](#recurring-pool-creation). Participants,
assets/uploads and public links are excluded for both kinds. The model cannot
supply a workspace, creator, ID, state, execution time or inert-default fields.
The server allocates the new container UUID from the proposal UUID. Separate
approved cards create separate containers, including when names are identical.

The full Tier 3 `before` card includes the reviewed workspace identity/name/
version, real admin and `container: null`. The `after` projection contains the
new ID, creator, requested fields and every fixed stored business field:
active event state, null recurrence/budget/link/conversion/completion/deletion
values and empty cover/outcome assets. Existing SQL defaults
`auto_generate_cycles: true` and `public_show_names: true` are preserved; an
event schedules no recurring jobs and its null public token exposes no link.
`created_at` and `updated_at` are previewed as `on_approval`; execution generates
the same actual instant for both and verified receipts carry the stored ISO
values. Names and descriptions remain untrusted display data.

The draft checks the complete eventual executed record against the existing
16 KiB storage limit before issuing the card, including the result copy,
bounded timestamps and bookkeeping. Text that fits individual character limits
can still exceed that encoded record limit; shorten metadata when rejected.
This check prevents a predictable receipt-storage failure after creation.

Approval uses the existing separate endpoint with a strict empty `{}` body.
The domain explicitly checks admin access and revalidates the workspace. The
opt-in `createContainer` service path rereads actual active non-proxy admin
membership and the non-deleted workspace, then inserts the server-owned ID,
exact reviewed values, inert defaults and execution timestamps. It verifies
the complete returned business state and time before required native auditing.
The ordinary HTTP creation path and recurring job behavior remain unchanged.

The existing Redis execution claim deduplicates approval; the containers primary
key also prevents repeated insertion of the same generated ID. INSERT errors,
PK collisions, transport uncertainty, malformed results and post-insert audit
failure retain the irreversible claim. There is no native replay or repair path.
Saved successful results can finish final agent auditing without another INSERT.
Every audit and status targets the preallocated container ID, even before the
new row exists or when result persistence is uncertain. Tier 3 agent metadata
includes the full reviewed before/after state. Role-scoped records and history
prevent member turns from restoring admin creation calls.

Fresh admin/workspace reads remain separate from INSERT. Stronger concurrent
eligibility protection requires a service/database decision and live Postgres
coverage. Unit checks cover explicit permission denial, normalized/fixed state,
Unicode and size boundaries, strict args/approval, stale context, uncertain
outcomes, duplicate approvals, receipts, scripted turns and mocked HTTP/SSE.
Live database concurrency and live model evaluation remain unverified.

### Recurring pool creation

`create_container` also creates a recurring pool when the model supplies
`container_type: "recurring"`; omitting the type still means an event. The same
Tier 3 card, admin-only gate, separate approval endpoint, preallocated ID,
execution claim and audit apply. The tool is one flat object; the combination
rules below are enforced by strict validation before any read or write.

Model-supplied fields: `name`, optional `subtitle`/`description`,
`enable_money`/`enable_tasks` (default false), `recurrence_cadence`
(`weekly`, `monthly`, `quarterly`, `yearly`, `custom`) and an explicit
`recurrence_start` (`YYYY-MM-DD`) are required. `recurrence_days` (1–366) is
required for `custom` and forbidden otherwise. Optional `recurrence_end` must
not be before the start. Optional `budget_target` is a positive amount with at
most two decimals and requires `enable_money`. Event fields (`event_date`,
`event_type`, `event_type_category`) cannot be combined with recurring fields.

Server-controlled and fixed: workspace, creator, ID, active status, timestamps,
`carry_forward_unpaid: false`, `auto_generate_cycles: true`, no public token,
`event_*` fields null/`other`, and the budget currency. The currency is the
workspace base currency pinned in the reviewed `before` context
(`workspace_base_currency`) and is never model-supplied; there are no exchange
rates and no foreign-currency or crypto budgets. A budget is stored with the
base currency, and no currency is stored when there is no budget.

Start-date floor: a pool must start today or later, judged on the UTC calendar
date. A past start is rejected at draft time, treated as stale at revalidation
(`AGENT_PROPOSAL_STALE`, nothing created) and rechecked inside the service
before the insert (conflict, nothing inserted). The check lives outside the
Zod schemas so stored records keep re-parsing as time passes. Users west of UTC
late in their day may need to choose the next date. Backfilling a past pool
is not supported through the agent because cycle generation would create every
past cycle as open.

The recurring card summary states that billing cycles and contribution targets
are generated afterwards in the background. **A receipt certifies that the pool
row exists, not that any cycle or target does.** After a verified insert the
service enqueues one `generate-cycles` job (`generate_months_ahead: 3`,
`attempts: 3`). A failed enqueue is logged and never fails or replays the
creation; the daily `cycle-gen-maintenance` job now enqueues generation for
every active recurring pool and so recovers it. Before this change that cron
job carried no container ID and generated nothing, so a pool whose initial
enqueue failed was never recovered. Maintenance is idempotent per container.

The execution path, uncertain-outcome handling (no automatic replay, indeterminate
receipts, retained claim) and verified-receipt rules are unchanged and are
checked against the full recurring stored state, including budget, currency and
schedule. Participants, targets, overrides and carry-forward are not available
through this tool; `add_participants` still supports events only, so a new pool
needs participants added elsewhere until that tool is extended.

Unit coverage: strict argument and cross-field rules, exact card/after state,
base currency, start-date floor (including crossing midnight before approval),
approval, tampering, saved-result integrity, uncertain outcomes, service insert
verification and enqueue behavior, maintenance fan-out, the scripted loop and
mocked JSON/SSE routes. Live Postgres/Redis/BullMQ integration, concurrent
writers and live model behavior remain unverified.

## Member creation

An admin can request a new member through the existing chat endpoint:

```json
{
  "message": "Create a proxy member named Chika Okafor, managed by me, with relationship cousin.",
  "conversation_id": null
}
```

`create_member` accepts only `display_name` and optional `is_proxy`,
`relationship_to_head`, `relationship_category`, `date_of_birth` and
`admin_notes`. Names are trimmed and use the existing 2–80 character limit;
relationship text and notes are limited to 100 and 1,000 characters. Optional
text is trimmed, with omitted or empty text stored as null. NUL and unpaired
Unicode surrogates are rejected; valid emoji pairs are supported. Birth dates
must be explicit valid `YYYY-MM-DD` calendar dates. The model must clarify
unclear requests and cannot calculate a birth date from an age.

The default is an ordinary member (`is_proxy: false`); a proxy requires explicit
proxy intent. Its manager is the requesting admin. Selecting another manager
is not supported in this milestone. Category defaults to `other`, and the
optional birth date defaults to null. The server fixes `role: member`,
`user_id: null`, active status, invitation/activity fields and contribution
counters. Creating this record does not create or link a login, send an
invitation, add participants or upload files. Requests to invite an existing
user or alter an existing member need clarification rather than silently
creating a duplicate. Separate approved creation cards create separate records,
including when display names match.

The Tier 3 card's `before` shows the freshly read workspace identity/name/version,
the current admin and `member: null`. Its `after` shows the complete new member
state, including the server-owned member UUID (the proposal UUID), proxy manager
and all fixed fields. `joined_at`, `created_at` and `updated_at` are
`on_approval`; successful receipts contain their actual stored timestamps.
Names, relationship text and admin notes remain untrusted display data.
Draft creation verifies that the complete eventual executed record fits the
existing 16 KiB storage limit, including the result copy and bookkeeping.

Approval uses the existing separate endpoint with strict empty `{}` input.
The handler rechecks admin access and reviewed context. The opt-in
`member.service.js#createMember` path then rereads the live, active, non-proxy,
non-deleted admin membership and non-deleted workspace before inserting the
exact reviewed state. It verifies every returned business field and all three
timestamps. The ordinary member HTTP creation path keeps its existing behavior.

The normal `member.created` audit is required. A proxy also receives a
`proxy_actions` record with that action enum, its member ID, authenticated
manager and agent/proposal metadata. The existing agent proposed/approved/
executed/rejected audits target the preallocated member UUID and retain the
full reviewed before/after state. Status and conversation receipts use
`member_id` and return the verified new-member state after successful execution.
They report that past creation and never grant account access or select a
target for another write.

The Redis execution claim prevents repeated approval from inserting twice;
the member primary key also prevents another insert using the same proposal ID.
Insert uncertainty, returned-state mismatches and failures in either native
audit retain an indeterminate claim. The executor never repeats that insertion.
A saved successful result can finish final agent auditing without another write.

Fresh eligibility checks, member insertion and auditing are separate operations.
Concurrent revocation or a crash between these operations can leave an applied
member with an uncertain receipt or incomplete audit. Stronger transactional
guarantees need a separate database design decision. Unit tests cover permission
and field boundaries, ordinary/proxy cards, stale and duplicate approvals,
uncertain outcomes, receipts, scripted clarification and mocked JSON/SSE flows.
Live PostgreSQL/Redis concurrency and model behavior remain integration and
evaluation work. No schema changes or dependencies are required.

## Participant additions

An admin explicitly selects one existing workspace member and one event for
the current chat request:

```json
{
  "message": "Add the selected member to the selected event with money tracking.",
  "selected_participant_addition": {
    "container_id": "<container-uuid>",
    "member_id": "<workspace-member-uuid>"
  },
  "conversation_id": null
}
```

Only this verified current pair offers `add_participants`. The member must be
active, non-deleted and non-proxy in this workspace; either a member or admin
membership is eligible, including a record without a linked login. The
container must be an active, non-deleted event in the same workspace. Existing
participation is rejected. Names, search candidates, UUIDs in prose, old
selections and receipts do not select either target. Ambiguous names require
the user to choose the member and event before requesting the card.

Strict model arguments contain only optional `money_enabled` and
`tasks_enabled`. Both default to false; a requested true flag requires the
corresponding event feature to be enabled. No targets, amounts, participant
notes, custom participation roles, group/bulk additions, proxies or recurring
pools are supported. Participation does not change the workspace member role,
create an account or send an invitation. Recurring additions need a separate
design because existing cycle overrides can generate contribution targets.

The full Tier 3 `before` card contains workspace identity/name/version, the
authenticated admin, event name/type/status/features/version, selected member
name/role/eligibility/version and `participant: null`. Text remains untrusted
display data. The complete `after` projection is:

```json
{
  "participant_id": "<proposal-uuid>",
  "container_id": "<container-uuid>",
  "workspace_member_id": "<workspace-member-uuid>",
  "money_enabled": true,
  "tasks_enabled": false,
  "role": null,
  "notes": null,
  "exclude_from_public": false,
  "added_by": "<authenticated-admin-member-uuid>",
  "added_at": "on_approval"
}
```

The proposal UUID fixes the new participation UUID. `added_at` is generated
on approval; verified receipts contain its stored ISO timestamp and every
field shown above. Status and conversation receipts identify `participant_id`,
`container_id` and `workspace_member_id` and report the past action. They never
restore a selection or authorize another write. The draft checks the complete
eventual executed record against the existing 16 KiB storage limit.

Approval uses the existing separate endpoint with strict empty `{}` input.
The handler explicitly checks admin access and revalidates the full selection.
The opt-in `participant.service.js#addParticipants` branch rereads the live,
active non-proxy admin and exact user link, workspace, member, event and absent
participation before inserting the reviewed state. Names or versions changing,
lost eligibility or a member added elsewhere invalidate the card. The ordinary
participant HTTP path keeps its existing behavior.

The Redis execution claim prevents repeated approval from inserting again.
The existing unique member/container pair uses duplicate-ignore upsert,
preserving any existing participant. Only an explicit successful empty result
proves that insertion made no change and produces a stale proposal. Database
errors, transport uncertainty, malformed or mismatched returned state and
post-insert required audit failures retain an indeterminate claim. This
proposal never retries the insertion. Saved successful results can complete
final agent auditing without another participant write.

The native `container.participants_added` audit is required. Agent
proposed/approved/executed/rejected audits target the event and include the
full reviewed before/after state. Fresh related-row checks, insertion and
auditing are separate operations; concurrency and partial failures across
them still require live Postgres/Redis integration coverage and a broader
transactional design decision. Unit tests cover role/scope/eligibility,
complete defaults, stale and duplicate approvals, uncertain outcomes,
receipt binding, scripted turns and mocked JSON/SSE flows.

## Task creation

An admin selects a container and, optionally, one assignee for the current
authenticated chat request:

```json
{
  "message": "Create Buy groceries for the selected member, due 2026-12-01.",
  "selected_task_creation": {
    "container_id": "<container-uuid>",
    "assignee_id": "<workspace-member-uuid>"
  },
  "conversation_id": null
}
```

Omitting `assignee_id` or passing null creates an unassigned task. Only this
verified current selection offers `create_task`. The container must be an
active, non-deleted, task-enabled event or recurring container in the current
workspace. An assignee must be an active, non-deleted, non-proxy member/admin
of that workspace with existing `tasks_enabled` participation in the
container. A member record without a linked login is eligible. Search
candidates, UUIDs in prose, other task/ledger selections, old selections and
receipts cannot supply either ID. Ambiguous names or a requested assignee
that is not selected require clarification and a current selection.

Strict model arguments contain `title`, optional `description` and optional
`due_date`. Titles are trimmed to 1–200 characters; descriptions are trimmed
to at most 2,000 characters, with omitted or empty descriptions becoming
null. NUL and unpaired surrogates are rejected. Dates must be valid explicit
`YYYY-MM-DD` calendar dates or null; omitted dates become null and explicit
past dates are allowed. Relative or ambiguous dates require clarification.
Proxies, proof uploads, custom sorting and status/admin
overrides are outside this tool's scope. Each separately approved card
represents one new task; several tasks use the separate atomic
[`bulk_create_tasks`](#bulk-task-creation).

The full Tier 3 `before` card contains workspace identity/name/version,
authenticated admin, container name/type/status/task setting/version,
optional assignee name/role/eligibility/member version and participation
ID/creation time, plus `task: null`. Names and task text remain untrusted
display data. The complete `after` projection is:

```json
{
  "task_id": "<proposal-uuid>",
  "container_id": "<container-uuid>",
  "title": "Buy groceries",
  "description": null,
  "assigned_to": "<workspace-member-uuid>",
  "due_date": "2026-12-01",
  "status": "pending",
  "completed_at": null,
  "completed_by": null,
  "completion_note": null,
  "proofs": [],
  "sort_order": 0,
  "created_by": "<authenticated-admin-member-uuid>",
  "deleted_at": null,
  "admin_confirmed_at": null,
  "admin_confirmed_by": null,
  "admin_note": null,
  "created_at": "on_approval",
  "updated_at": "on_approval"
}
```

The proposal UUID fixes the new task UUID. Both timestamps are generated
together on approval; successful results verify every field and both stored
timestamps. The draft checks the eventual executed record against the
existing 16 KiB limit. Status and conversation receipts bind `task_id` to
`proposal_id`, and identify `container_id` and nullable `assigned_to`, even
before execution. Verified results carry the full creation state. Receipts
describe the past creation; later overdue processing or edits can change the
task's current state. They never restore selection or authorize another write.

The fifteen-minute card uses the existing separate approval endpoint with strict
empty `{}` input. Handlers explicitly check admin access. Approval revalidates
the full reviewed context; the opt-in `task.service.js#createTask` branch
rereads the active non-proxy admin and exact user link, workspace, container,
optional member and participation immediately before INSERT. Changed names
or versions, replacement participation, lost eligibility or revoked admin
access invalidate the reviewed creation before insertion.

The fixed primary key and Redis execution claim prevent repeated approval
from creating another task. INSERT errors, including primary-key conflicts,
transport uncertainty, malformed/mismatched stored state and required native
audit failures retain an indeterminate claim. Approval never retries that
insertion. Saved successful results can finish final agent auditing without
another task write.

The native `task.created` audit is required before assignment notification.
It records the title, agent origin and proposal ID. Agent
proposed/approved/executed/rejected audits target the new task and include the
full reviewed before/after state. Assigned tasks use the existing notification
sender with dedup key `task_assigned:<task-id>`; notification failures are
logged and do not invalidate a verified, audited creation. Unassigned tasks
have no assignment notification.

Fresh related-row checks, INSERT and auditing are separate operations. Live
Postgres/Redis integration coverage is still needed for concurrent eligibility
changes and partial failures across those operations; stronger transactional
guarantees need a separate design decision. Unit coverage includes explicit
role checks, assigned/unassigned defaults, stale/duplicate approvals,
uncertain outcomes, bound records/receipts, scripted turns and mocked JSON/SSE
flows. This milestone requires no schema changes or new dependencies.

## Dispute creation and secondary confirmation

Members and admins explicitly select their own confirmed contribution for
the current authenticated chat request:

```json
{
  "message": "Dispute this contribution because the recorded amount does not match my payment.",
  "selected_dispute_entry": {
    "container_id": "<event-container-uuid>",
    "entry_id": "<own-confirmed-entry-uuid>"
  },
  "conversation_id": null
}
```

Only this verified current selection offers `raise_dispute`. The caller must
have active, linked, non-proxy membership in the current workspace. Ownership
is required even for admins. The contribution must be confirmed, positive,
non-crypto and in the workspace base currency, with equal original/base
amounts and no recurring cycle or correction link. Its event must be active,
non-deleted and money-enabled. No open dispute may already exist. Current
container participation is not required to dispute a historical contribution.
Pending entries, expenses, recurring pools, proxies, bulk/on-behalf actions
and dispute resolution are outside this tool's scope.

Strict model arguments contain only the requested `reason`, trimmed to
5–1,000 characters. NUL and unpaired surrogates are rejected. Missing or
ambiguous reasons require clarification. Names, IDs in prose, searches,
other selections, previous cards, receipts and messages saying “confirm”
cannot supply the selection or either decision.

Existing uploaded proofs do not prevent raising a dispute. Proof metadata
and private idempotency keys are excluded from this approval projection;
the tool never uploads, inspects or claims to preserve attachment contents.
The existing ledger immutability trigger freezes confirmed financial fields
while allowing proofs to change. Restricting this tool to confirmed entries
and excluding mutable proofs allows the existing RPC to remain in use
without a schema change. Nullable legacy recording/confirmation fields are
preserved exactly.

The full Tier 4 `before` contains workspace identity/name/currency/version,
authenticated caller identity/name/role/version, event identity/name/type/
status/money setting/version, all reviewed immutable entry fields and
`dispute: null`. The `after` contains that same entry with `status: disputed`
and the complete new dispute state:

```json
{
  "dispute_id": "on_confirmation",
  "workspace_id": "<workspace-uuid>",
  "ledger_entry_id": "<selected-entry-uuid>",
  "raised_by": "<authenticated-caller-member-uuid>",
  "reason": "The recorded amount does not match my payment.",
  "status": "open",
  "resolution_note": null,
  "resolved_by": null,
  "raised_at": "on_confirmation",
  "resolved_at": null,
  "notes": []
}
```

The card also carries `secondary_confirmation: { method: "typed", phrase:
"confirm" }`. Postgres generates the actual dispute UUID and timestamp
inside `raise_dispute_atomic`; the dispute UUID is independent of the
proposal UUID. The eventual executed record is checked against the existing
16 KiB limit before the card is stored or audited. Names, notes and the
reason remain untrusted display data.

First send the normal authenticated approval request with strict empty `{}`
input:

```text
POST /v1/workspaces/:workspaceId/agent/proposals/:proposalId/approve
```

It audits approval and revalidates the reviewed context. It opens no dispute
and returns:

```json
{
  "data": {
    "proposal_id": "<proposal-uuid>",
    "status": "awaiting_confirmation",
    "confirmation_token": "<server-generated-uuid>",
    "expires_at": "<original-card-expiry>"
  }
}
```

After the user explicitly types `confirm`, send a separate authenticated
request to:

```text
POST /v1/workspaces/:workspaceId/agent/proposals/:proposalId/confirm
```

Its strict body is:

```json
{
  "confirmation": "confirm",
  "confirmation_token": "<token-from-approval-response>"
}
```

The literal is case-sensitive. The token is scoped through the saved
user/member/workspace/role record and must match that exact proposal.
Approval retries return the same token without extending the original
fifteen-minute deadline. A known token cannot replace approval; confirming a
pending/approving card returns `AGENT_PROPOSAL_CONFIRMATION_REQUIRED` (409).
A wrong valid token returns `FORBIDDEN` (403); invalid bodies return 400.
The confirm endpoint rejects Tier 2/3 cards and never calls the model.
Both decision endpoints use the per-user `agentActionLimiter` and return
`Cache-Control: no-store` on success.

The confirmation token is server-record bookkeeping. It is returned only
by explicit approval and is never added to proposal cards, stored chat
history, provider context, status/conversation receipts or audit metadata.
An approved card can still be rejected while awaiting confirmation; CAS
settles reject/confirm races. Once confirmation is processing, use the same
confirmation request to retry. Approval cannot bypass that step.

Typed confirmation first requires the stable, dedicated
`agent.action_confirmed` audit, then rechecks fresh membership, ownership,
all reviewed context and expiry before acquiring the irreversible execution
claim. The native reviewed branch rechecks the real caller and exact user
link again before invoking the existing RPC. It verifies the complete new
dispute, requires `dispute.raised` auditing, then rereads the selected entry
and verifies the immutable financial fields with disputed status. Admin
notifications use the existing sender with dedup key
`contribution_disputed:<dispute-id>`; notification failures are logged
separately and do not invalidate a verified, audited result.

Sensitive agent audits include the full before/after projection, sensitivity
and secondary-confirmation tags, the server turn UUID as `session_id` and
the actual scoped conversation UUID as `conversation_id`. Stateless turns
use null for the latter. Native auditing receives that same stored trace.
Stable audit IDs make approval/confirmation/final-audit retries idempotent.

The RPC atomically inserts the dispute and changes the ledger status, with
row locking and the existing unique open-dispute index. Only explicit null-
data PostgreSQL rejections for known eligibility/uniqueness failures prove
that no mutation occurred and become stale proposals. RPC transport,
malformed result, post-read and required native audit uncertainty retain the
execution claim; the mutation is never replayed. Pre-execution malformed or
unavailable reads remain retryable. Saved results can finish final agent
auditing through approve or confirm without another RPC.

Status and conversation receipts use the selected `entry_id` and
`container_id`; successful results contain the actual dispute ID and full
verified dispute/entry projection. `awaiting_confirmation` and
`confirmation_pending` are result-free and do not confirm execution. A
receipt describes the past opening; later dispute resolution can change
current state. Fresh actor/container checks, RPC, auditing, Redis storage
and post-read are separate operations. Live Postgres/PostgREST/Redis coverage
is still needed for text casts, deployed immutability, concurrent eligibility
changes and partial failures across them.

## Admin dispute resolution

An admin explicitly selects an open dispute for the current authenticated
chat request:

```json
{
  "message": "Resolve this dispute. The payment was checked and the recorded contribution is correct.",
  "selected_dispute_resolution": {
    "dispute_id": "<dispute-uuid>"
  },
  "conversation_id": null
}
```

Only this current verified selection offers `resolve_dispute`. The caller
must have active, linked, non-proxy admin membership. The dispute must be
open, have null resolution fields, and be raised by the same active non-proxy
member who owns its contribution. An owner without a currently linked login
is supported. Current container participation is not required.

The contribution must currently be disputed, positive, non-crypto and in the
workspace base currency, with equal original/base amounts, no recurring cycle
or correction link, and recorded `confirmed_by`/`confirmed_at`. Its event must
be active, non-deleted and money-enabled. The confirmation-field requirement
conservatively narrows this milestone; it does not reconstruct legacy history.
Entries missing those fields remain outside resolution scope even when they
were eligible for the separate dispute-creation tool. Recurring pools,
expenses, proxies, disputes raised on behalf of another member, bulk closure
and financial corrections are outside this tool's scope.

Strict model arguments contain only `resolution_note`, trimmed to 10–1,000
characters, with NUL and unpaired surrogates rejected. Missing or ambiguous
notes require clarification. The server binds `dispute_id`, `entry_id` and
`container_id` from the current selection; IDs in prose, searches, other
selections, prior cards and receipts cannot choose or approve this action.

The full Tier 4 `before` includes workspace/admin/event names and versions,
the contribution owner's name/role/version, all immutable reviewed entry
fields, and the existing dispute identity, reason, raiser and timestamp.
The `after` preserves those entry fields and existing dispute details, with
these exact closing changes:

| Field | Before | After |
|---|---|---|
| Dispute status | `open` | `resolved` |
| Entry status | `disputed` | `resolved` |
| Resolution note | `null` | Exact requested, trimmed note |
| Resolver | `null` | Authenticated admin member ID |
| Resolution time | `null` | `on_confirmation` until execution |

The existing ledger treats a resolved contribution as paid. Resolution
preserves amounts and original recording/confirmation metadata; it does not
create a correction or alter financial values. Summaries still come from
tools, without model arithmetic. Uploaded proofs and appended dispute notes
are eligible but excluded from the review/result projection, along with
private idempotency keys. The tool never uploads, inspects or freezes those
mutable contents. Existing services update dispute closing fields and notes
separately; the unchanged RPC preserves the notes column.

Use the [same two-step approval and typed-confirmation API](#dispute-creation-and-secondary-confirmation).
The full card carries `secondary_confirmation: { method: "typed", phrase:
"confirm" }`. Empty `{}` approval audits and revalidates, then returns the
private token with the original expiry. A separate strict confirm request
records the required secondary audit and checks fresh state before claiming
execution. Chat text cannot perform either decision. Tokens never enter
cards, provider context, history, status receipts or audits.

The reviewed native branch independently verifies the authenticated admin,
owner and scoped context, then calls `resolve_dispute_reviewed_atomic`. Inside
the transaction, that RPC locks the workspace, ordered actor/owner members,
event, ledger entry and dispute; it rechecks eligibility and the complete
approved snapshots. Both conditional updates must affect exactly one row or
the transaction rolls back. It returns both whitelisted projections, not a
later post-read. Verify all returned stable fields and the exact server-generated
resolution instant before requiring `dispute.resolved` auditing with the saved
session/conversation trace. The stored timestamp is retained verbatim.
Best-effort raiser notifications use `dispute_resolved:<dispute-id>` deduplication.

Only null-data PostgreSQL `P0001` with exact `REVIEWED_DISPUTE_STALE` proves a
reviewed no-write rejection and becomes a stale card. Transport/malformed-result
and required native-audit uncertainty retain the irreversible claim. Saved
results can finish final agent auditing through approve or confirm without
another RPC. Status and continuation receipts bind the same dispute, entry
and container IDs; successful results require both resolved states and preserve
all reviewed financial fields. Pending confirmation receipts certify no write.

Required native auditing, Redis storage and final auditing remain separate
from the mutation transaction; no durable automatic replay is introduced.
Ordinary HTTP resolution retains its signature and dispute-only result but
now locks entry before dispute and requires both transitions. This matches the
ordinary raise RPC's lock order. Both resolvers have pinned search paths and
service-role-only execution grants; independent handler authorization remains
mandatory. Target database deployment and ACL inspection are still pending.

#### Integration coverage and deployment status

`tests/integration/database/dispute-proposals.test.js` adds 12 cases through
real domain/proposal services, Postgres/PostgREST and Redis (no paid model
calls). Supported-flow assertions cover both Tier 4 gates, stored financial
projections, exact reason/resolution note and timestamps, owner/admin scope,
receipts, duplicate decisions, native/lifecycle audit deduplication and
notification records. Fault-injection cases exercise a required secondary
audit outage before mutation, final audit recovery from a saved result, and
native-audit/lost-RPC-response uncertainty after real committed mutations.
Ordinary service callers retain their dispute-only result shape.

**Execution status:** the dispute integration suites (`dispute-proposals`,
`dispute-resolution-atomic` and `dispute.routes`) passed locally, 44 tests, against
Postgres 16 with `migrations/001_schema.sql`, PostgREST v12.0.2 and Redis. That
is not a CI run and does not certify a target database or its real Supabase
roles. The separate `dispute-resolution-atomic.test.js` suite adds ordinary/reviewed resolver races,
competing eligibility edits, mandatory row-count rollback regressions and
rollback-only role/ACL fixtures. Unsafe partial outcomes are not accepted.

See [the core checklist](CORE_COVERAGE.md) for verification status and the
approved reviewed-resolution SQL patch
(`resolve_dispute_reviewed_atomic` in `migrations/001_schema.sql`). It is implemented in source and wired
into the reviewed service branch, **not deployed** to any existing database.
Reviewed raise now uses the approved
`raise_dispute_reviewed_atomic` function in `migrations/001_schema.sql`: it
locks and revalidates workspace, actor, container and entry and returns both
verified projections from one transaction. The ordinary HTTP raise keeps its
contract and gains a required ledger transition.

## Admin ledger confirmation

An admin explicitly selects an entry for the current chat request:

```json
{
  "message": "Confirm the selected contribution.",
  "selected_ledger_entry": {
    "container_id": "<container-uuid>",
    "entry_id": "<entry-uuid>"
  },
  "conversation_id": null
}
```

The backend validates the pair and fresh admin membership before offering
`confirm_ledger_entry`. Historical confirmation tool calls are also restricted
to admin turns. Its model arguments are strictly `{}`. IDs, amounts,
contributor/confirmer, timestamps and force cannot come from model arguments.
Names, search candidates, IDs in prose, previous cards and receipts do not
select an entry. Ambiguous results require the user to choose a target.

This tool supports `pending` or `proof_uploaded`, non-crypto contributions in
the workspace's freshly read base currency, with identical original/base
amounts, in active event containers or in an open cycle of an active recurring
container. The contributor must have active, non-deleted, non-proxy membership
and money-enabled participation. Expenses, corrections, disputes, foreign
currency, crypto, proxies and force overrides remain outside this tool.

### Attached proofs and recurring cycles

A proof-free pending event contribution keeps the original card shape exactly.
Any other eligible entry uses an extended card:

- **Proofs.** `status: proof_uploaded` requires at least one attached proof and
  `pending` requires none; any other combination is refused. Up to 10 proofs
  are shown as `{ name, size, mime_type, uploaded_by, uploaded_at }`. Storage
  paths never appear in a card, model context, receipt or history. Instead the
  card carries `proofs_digest`, the SHA-256 of the exact stored proofs array, so
  an added, removed or replaced file makes the card stale. Direct file viewing
  stays in the existing UI.
- **Cycles.** A recurring container's entry must belong to a cycle of that
  container whose status is `open`; the card shows cycle ID, number, dates and
  status. `upcoming`, `closed` and `skipped` cycles are refused (a conservative
  choice: the ordinary HTTP confirmation does not check cycle state). An event
  contribution that names a cycle is refused.
- **Execution.** The guarded UPDATE conditions on the reviewed status, cycle and
  the freshly read raw proofs, which were first verified against the reviewed
  digest. As elsewhere, related reads are not atomic with the UPDATE: a proof
  upload or cycle close landing in that window needs a database/RPC decision.
  The result is verified against the card, with proofs re-projected and
  re-digested before anything is returned.

The Tier 3 `before` card includes the complete pending entry business snapshot,
contributor label, container/version, currency and reviewed eligibility. The
`after` snapshot fixes the same IDs, recorded identity/time, exact decimal
amounts, currency, note, payment method and the reviewed proofs, changing only
`status: confirmed`, `confirmed_by` to the authenticated admin and
`confirmed_at: on_approval`. That timestamp is a plan: the service generates
the actual confirmation time during execution and returns the stored ISO value
in the receipt. Proposal creation never confirms an entry. Names and notes
remain untrusted display data.

Approval uses the existing separate endpoint and a strict empty `{}` body.
The domain explicitly checks admin access before calling ledger services and
rereads the full reviewed context. The opt-in ledger service path performs its
own fresh admin/eligibility checks, then conditionally updates only the exact
reviewed pending entry. Predicates cover every reviewed ledger business field,
workspace/container identity, nullable fields and empty proofs. A changed
amount, note, contributor, state or proof invalidates the approval. An explicit
zero-row update with no database error proves no mutation; query/transport or
returned-data uncertainty and failures after the update retain the irreversible
execution claim and never authorize a repeat.

One approved card executes once through the existing Redis state machine.
Successful confirmation preserves contributor notifications and the existing
ledger-confirmed audit. Every agent audit targets the known ledger entry;
Tier 3 metadata includes the reviewed before/after state. Verified receipts
contain the complete confirmed entry projection and actual confirmation time,
without internal keys or extra storage data. Record and receipt validation
binds every returned field to the approved card. Retries can finish final agent
auditing from a saved result without confirming or notifying again.

The entry predicates guard the row being confirmed. Related workspace,
membership, container and participation reads are separate from the update,
and existing HTTP writers retain their previous behavior. Global concurrent
writer/eligibility protection needs a broader service or database/RPC decision
and live Postgres integration coverage. Read-only turns retain the existing
membership-cache policy: application changes invalidate immediately, while
external edits or missed invalidation can retain a cached role for up to
30 seconds. Confirmation selection/drafts, approval, execution and actual
saved-receipt lookups reread membership. Unit coverage includes explicit role
denials, exact snapshots/CAS predicates, stale state, duplicate/concurrent
approvals, uncertain outcomes, scripted model turns and mocked HTTP/SSE flows.
Live database concurrency and live model behavior remain unverified.

## Self contributions

After the user explicitly selects an eligible container, send its ID with the
current chat request:

```json
{
  "message": "Submit my NGN 5,000 contribution to the selected container by bank transfer.",
  "selected_container_id": "<container-uuid>",
  "conversation_id": null
}
```

Only that verified request offers `create_ledger_entry` to the model. Its
arguments are `amount` (positive plain decimal text), `currency`, and optional
`payment_method`/`note`. Amounts may contain at most 13 integer digits and two
decimal places; signs, commas, exponents, excess precision and numeric JSON
values are rejected. Text normalization removes leading zeros and pads cents
without rounding. Supported payment methods are `cash`, `bank_transfer`,
`mobile_money` and `other`; notes have at most 500 characters. Either optional
field may be null, and omitted fields become null.

This tool supports self contributions in the workspace's freshly read
base currency, in active event containers or in one open cycle of an active
recurring container, with money tracking enabled for both the container and the
caller's participation. The authenticated membership
must be active, non-deleted and non-proxy. Admins use their real role and follow
the same pending-submission rule. Foreign currency, expenses,
crypto, acting on behalf of others, force overrides and uploads are outside
this tool. IDs in chat text, search candidates and historical selections do
not select a target; ambiguous container names require an explicit choice.

### Recurring cycles

For a recurring container the client sends the explicitly chosen cycle beside
the container, in the same request:

```json
{
  "message": "Submit my NGN 5,000 contribution to this cycle.",
  "selected_container_id": "<recurring-container-uuid>",
  "selected_cycle_id": "<cycle-uuid>",
  "conversation_id": null
}
```

`selected_cycle_id` without `selected_container_id` is rejected, as is a cycle
for an event container or a recurring container without a cycle. The cycle is
never a model argument: the server reads it through the ledger service, which
requires that it belongs to the selected container and has status `open`.
`upcoming`, `closed` and `skipped` cycles are refused, so is a cycle read that
returns another container's row. The reviewed context additionally carries the
cycle ID, number, start/end dates and status; the card summary names the
selected cycle, and the pending entry's `cycle_id` is that exact ID. Admins
still submit pending entries. Recurring pool totals are not computed or shown.

Cycle state is rechecked at selection, draft, approval and again immediately
before the INSERT. As for events, these service checks are not atomic with the
INSERT: a cycle closed in that window can still receive the pending entry
(admin review remains the control). Closing it atomically needs a database/RPC
design decision. Result verification requires the stored `cycle_id` to equal
the reviewed one, and receipts and status projections carry it.

The server fixes the contributor and container, copies the exact amount into
`original_amount` and `base_amount`, and fixes `entry_type: contribution`,
`cycle_id: null`, `is_crypto: false`, `status: pending`, and null confirmation
fields. The card shows the reviewed eligibility context and complete pending
entry values. Container names and notes remain untrusted display data. The
model cannot supply IDs, a base amount, status, an idempotency key or force.

Proposal creation audits and pauses without inserting an entry. Approval uses
the existing separate endpoint with an empty `{}` body. The service refreshes
workspace currency, member identity/role, container eligibility and own
participation during selection, draft creation and approval, then again before
the native insertion. Changed currency, container identity/version or
participation invalidates the card. These service checks are not atomic with
the INSERT; stronger protection against concurrent eligibility changes needs
a database/RPC design decision and live integration coverage.

The native ledger idempotency key is generated from the server proposal ID.
Existing rows and unique-key race winners must match the exact workspace,
container, contributor/recorder, amounts, currency, note, payment method and
pending state before being returned. Native idempotency must be enabled for
this tool. Repeated approval of one card returns the same verified result
without repeating the entry, notifications or audits. Separately approved
proposals represent separate submissions; the keyed path does not use the
existing ten-minute duplicate heuristic.

Successful submission keeps the existing notification and ledger-submitted
audit flow. Agent proposal/approval audits target the container; the executed
audit targets the newly created ledger entry. Receipts expose the entry ID,
stored amounts as exact decimal text, currency, pending state and recorded
timestamp, without proofs or internal idempotency keys. They confirm submission
and do not imply admin confirmation. Transport, result-verification or
notification/audit uncertainty after insertion retains an irreversible
execution claim; the backend does not repeat or try to repair that money write.

Unit coverage includes strict amount validation, role/scope/eligibility
denials, exact replay binding, stale approvals, uncertain outcomes, scripted
model turns, real-service query boundaries, and mocked HTTP/SSE workflows.
Live Postgres concurrency and live model behavior remain integration/evaluation
work.

## Own task progress

After the user explicitly selects a task, send its task/container pair with
the current chat request:

```json
{
  "message": "Mark my selected task complete and add the note Done.",
  "selected_task": {
    "container_id": "<container-uuid>",
    "task_id": "<task-uuid>"
  },
  "conversation_id": null
}
```

The server rereads active membership and the task through the existing task
service. The task must be assigned to the caller, including for admins, and
its parent must belong to the authenticated workspace. Only pending,
in-progress or overdue tasks without admin confirmation are eligible.
Completed/cancelled task reopening, reassignment, admin confirmation and proof
changes are outside this Tier 2 tool.

Only a verified current-request selection offers `update_task` to the model.
Its arguments contain `status` (`in_progress` or `completed`) and optionally
`completion_note` (at most 1,000 characters, or null to clear it). An omitted
note preserves the stored note. The model cannot supply task/container IDs,
admin fields, or other task edits. A UUID in chat text, a search candidate, or
a historical selection does not select a task; ambiguous names need an explicit
choice. A no-op request is rejected without creating a card.

The card contains the resolved IDs, requested changes, reviewed task identity,
assignee, status, note and version, and exact resulting status/note. Titles and
notes remain untrusted display data; proofs, storage paths and admin notes are
excluded. Proposal creation audits and pauses the loop without updating the task.

The existing separate approval endpoint accepts `{}` and rechecks membership,
ownership and the reviewed snapshot. The task service also uses an optional
conditional update against the reviewed fields and deletion state. A changed,
reassigned, deleted or admin-confirmed task invalidates the proposal. Successful
completion keeps the existing task notification and audit flow with authenticated
actor context, plus the agent action audit stages. Repeated approval returns the
same result without repeating the update or notifications.

Task status receipts include `task_id` and `container_id`. Confirmed results
contain stored status, completion note, completion timestamp and update timestamp;
they do not imply admin confirmation. Uncertain execution remains indeterminate
and cannot be retried as a fresh execution of that proposal.

Unit tests cover handlers, scripted model turns, mocked HTTP/SSE workflows and
the real task service with a mocked database. Live Postgres concurrency and live
model behavior still require integration/evaluation coverage.

## Dispute notes

`add_dispute_note` is a Tier 2 proposal enabled only by the current request's
`selected_dispute_note: { dispute_id }`. The server re-reads fresh authority: an
active non-proxy member who is an admin or the dispute's raiser, on an open
dispute in the authenticated workspace. The model supplies only `note`
(trimmed, 1–1000 characters, no NUL or lone surrogates). The card binds the
immutable dispute identity (id, entry, raiser, reason, raised time), the exact
note and the authenticated author as `before`/`after`. Existing notes are
deliberately not bound, so a concurrent note never makes the card stale.

Approval revalidates the selection (stale on any change), then calls
`add_reviewed_dispute_note`, which uses `add_dispute_note_atomic`: one UPDATE of
the locked dispute row appends to the latest committed notes, re-derives
authority and openness under lock, and records the author and a server
timestamp. The returned last note must match the approved note and author.
Only the RPC's typed `DISPUTE_NOT_FOUND`, `DISPUTE_ACCESS_DENIED` and
`DISPUTE_NOT_OPEN` rejections are definite conflicts (HTTP 409
`AGENT_PROPOSAL_STALE`); any other outcome is uncertain and blocks retries, as
the append is not idempotent. The existing HTTP note route now uses the same
atomic RPC, which fixes a lost-update race when two notes arrive together.
Resolved disputes keep accepting notes through that HTTP route; the agent
requires an open dispute. Audit uses the generic proposal stages targeting the
dispute; there is no separate note audit action.

## Disputes on recurring contributions

`raise_dispute` and `resolve_dispute` now also accept a confirmed base-currency
contribution in an active, money-enabled **recurring** container whose `cycle_id`
belongs to that container; event containers still require no cycle. The cycle's own
status (open or closed) does not matter: a dispute concerns a confirmed money record,
and resolving one changes no amounts (both records end `resolved`).

The rule is enforced in four places that must agree: the reviewed database functions
(under lock, patched in `migrations/001_schema.sql`), the dispute service reads (the
cycle row must belong to the container), the card/selection validation
(`disputeScopeConsistent`: event => no cycle, recurring => a cycle) and the read-loop
selection check. The card shows the cycle on the entry in both `before` and `after`.
Proxy-owned entries stay out: `disputes.raised_by` is tied to the entry owner and a
proxy has no login, so that needs a product decision about who the disputing party is.

## Contributions recorded for another member

`record_contribution_for_member` is an admin-only Tier 4 tool enabled by the
current `selected_ledger_on_behalf` (`{ container_id, contributor_id }`). It is a
**separate tool** from the Tier 2 self-contribution `create_ledger_entry` because
the orchestrator takes the tier (and so the secondary-confirmation requirement)
from the tool definition, and one name cannot be both tiers.

Decisions made for the open scope question (conservative; each is a one-line
relaxation if you want it broader):

- **Admin only**, and never for the admin themselves: your own contribution keeps
  the existing self flow, which stays pending for review.
- **Regular members:** any admin may record for an active member.
- **Proxy members:** only the proxy's **manager** (`proxy_managed_by`) may record,
  stricter than the ordinary service (any admin) so a proxy's money is only
  touched by the person responsible for them.
- Active **event** containers with money tracking, an active participant with
  money tracking enabled, workspace **base currency only**, no cycle, no crypto,
  no expense, no force override.

**Truthful status.** As in the ordinary service, an entry recorded by an admin for
someone else is **confirmed immediately**; it does not wait for review. The card
summary, the plan (`status: confirmed`, `confirmed_by` the admin) and the tool
description all say so. The model supplies only amount, currency, optional payment
method and note.

The entry is created with the proposal's ID and the key `agent:<id>`, so a repeat
finds the same row. For a proxy member the `proxy_actions` record is written
**before** the entry and removed again if the entry insert fails definitively (the
ordinary service ignores that insert's result). A lost connection on the entry is
indeterminate and never replayed; a replay requires the proxy action to exist.
Execution audits `ledger.confirmed`. Residual: eligibility is read just before the
insert without locking; closing that needs an RPC.

## Invite revocation and group deletion

Two admin-only Tier 4 tools take no model arguments; each target comes only from
the client's explicit selection in the same request, and each executes only after
a separate authenticated typed `confirm` request.

**`revoke_invite`** (`selected_invite: { invite_id }`). Removes one **unused**
invite link so it can no longer be used to join. The invite token is a bearer
secret: the reviewed path never selects it, and the card, model context, stored
result, receipts and audits never contain it. A used invite records who joined
and is never removed here. The card shows who created the invite, when, when it
expires and whether it is still `available` or `expired`. Execution is one
conditional DELETE that also requires `used_at IS NULL`, the reviewed creator and
the reviewed expiry, so an invite accepted in the window is never erased. The
ordinary revoke has no native audit event; the agent's `agent.action_*` audits
(target `invite_link`) record it.

**`delete_group`** (`selected_group_deletion: { group_id }`). Permanently deletes
one group and its membership rows (database cascade); members, containers and
participants are untouched. The card shows the group name and the membership
count **at review**, because a member added a moment later is removed with the
group (not one transaction with the count). The DELETE is conditioned on the
reviewed `updated_at`, the returned row is verified, and `group.deleted` is
audited with the reviewed count.

Both treat an uncertain outcome (lost connection, unexpected row) as
indeterminate and never replay it. Residual: neither delete is atomic with the
final read; a competing writer in that window needs an RPC to close.

### `create_invite`

An admin's `selected_invite_creation: {}` enables the Tier 3 `create_invite`. It
takes no arguments and keeps the existing seven-day link and native audit
(`member.invited`). The link is a bearer secret and is delivered **once**:

- It is generated at execution and returned from the service only on the first
  creation; the service never selects the token back.
- The orchestrator gained a small additive hook (`proposal.service.js`): a domain
  may attach a one-time reply to its result under the global symbol
  `kith.agent.one_time_reply`. The property is non-enumerable, so it is never
  serialized into the stored record, receipts, status, history, audits or provider
  context, and only the first execution response carries it as `one_time`
  (the controller already sends `Cache-Control: no-store`). Repeated approvals,
  status reads and receipts omit it.
- The stored result holds only identifiers and the expiry. The model is told it can
  never see or repeat the link.
- The invite takes the proposal's ID, so a repeat finds the same row and returns
  no link. If the first response is lost the link cannot be recovered: revoke that
  invite (`revoke_invite`) and create another.

This hook changes shared infrastructure outside the tool files; it is additive and
covered by tests that scan Redis, receipts and audit calls for the secret.

## Groups

Three admin-only Tier 3 tools manage groups. Each target comes only from the
client's explicit selection in the same request, never from the model, IDs in
prose, searches, history or receipts, and the exact member set is bounded to 25.

| Selection | Tool | Model supplies |
| --- | --- | --- |
| `selected_group_creation: { member_ids }` (may be empty) | `create_group` | `name` (1–80), optional `description` (≤300) |
| `selected_group: { group_id }` | `update_group` | `name` and/or `description` (null or empty clears) |
| `selected_group_members: { group_id, member_ids }` | `add_group_members` | nothing |

The ordinary HTTP group functions are unchanged. The reviewed variants differ on
purpose: every selected member must exist, unremoved, in this workspace, and an
invalid member **rejects** the request instead of being skipped or counted as
success (the ordinary add counts invalid members as "already in group"). Inactive
and proxy members are shown with their flags, since the ordinary service allows
them. Duplicate IDs are rejected. Group names need not be unique.

- **create_group.** The group is created with the proposal's ID as its primary
  key, so a repeated request finds the same row instead of creating a second
  group. Members are inserted with `ignoreDuplicates` and the written set must
  equal the reviewed set. If the member write fails definitively, the group created
  moments ago is deleted so the request is all-or-nothing; if that cleanup also
  fails, or a connection is lost mid-write, the outcome is indeterminate and never
  replayed. The ordinary create only logs member failures and leaves an empty
  group.
- **update_group.** Version-guarded: the UPDATE carries the reviewed `updated_at`,
  so any concurrent edit makes it a no-op (stale). Updates identical to the current
  values are rejected up front.
- **add_group_members.** Members already in the group are listed on the card and
  reported as already in the group, never as added; at least one must be new. After
  the write every selected member must be present. If a concurrent writer added one
  first, the added/already split may differ from the card but the selected set and
  total may not.

Receipts and audits (`group.created`, `group.updated`, `group.members_added`) come
from verified rows. Removing members and deleting groups are not available here.

Residual: a reviewed member can be removed between the final read and the write,
and group creation is not one database transaction; closing both needs an RPC.

## Proof removal

The current `selected_ledger_proof` (`{ container_id, entry_id, proof_index }`,
position 0–9) enables Tier 4 `delete_proof`. It takes no model arguments and
removes the metadata record of exactly that one attached proof.

It is never an upload, replacement or finalization, never deletes the stored file
(the ordinary removal does not either), and never changes the entry's amounts or
status. Removing the last proof leaves a `proof_uploaded` status unchanged (as the
ordinary removal does); the card states `entry_status_unchanged` and how many
proofs remain.

Who and when: a member may remove proofs only from their own `pending` or
`proof_uploaded` contribution; an admin may also remove them from a `confirmed`
contribution (proofs are exempt from the ledger lock). `disputed` and `resolved`
entries are evidence of a dispute and are refused by the agent even for admins
(stricter than the ordinary service). Non-crypto base-currency contributions in
active money-enabled containers only.

The position is positional and unstable, so the card binds the exact proof
(path-free name, size, type, uploader, time), the full list and SHA-256 digests of
the stored proofs before and after. Approval is followed by a separate typed
`confirm`. Execution issues one conditional `UPDATE ... RETURNING` that sets only
`proofs` and carries every reviewed field plus the exact stored proofs, so any
added, removed, replaced or reordered attachment makes it a no-op (stale). The
returned row is verified (remaining proofs and digest, all other fields
unchanged) before a path-free result is reported. There is no idempotency key, so
an uncertain outcome is indeterminate and never replayed. Same residual as entry
deletion: the proofs predicate needs a live-database check.

## Ledger entry deletion

The current `selected_ledger_deletion` (`{ container_id, entry_id }`) enables
Tier 4 `delete_ledger_entry` for members and admins. It takes no model
arguments: the target comes only from the explicit selection.

Eligible entry: a `pending` or `proof_uploaded`, non-crypto, base-currency
`contribution` with identical original/base amounts, in an active money-enabled
event or recurring container, with no linked dispute or correction. A member may
delete only their own entry; an admin may delete any eligible entry (the same
owner/admin rule as the ordinary delete). Confirmed, disputed, resolved and
reversed entries are immutable ledger records (database trigger) and are never
deletable here; the card text points to a separate admin correction instead.
Expenses are not supported by this tool.

The card shows the exact entry, its attached proofs as path-free metadata with
the SHA-256 digest of the exact stored proofs, and the counts that will be
removed (`ledger_entries_deleted: 1`, `proof_records_deleted: n`). Deleting
removes the entry and its proof records; **stored proof files are not deleted by
this action** (the ordinary delete does not remove them either), and the card
and tool description say so.

Approval creates a private token; a separate authenticated typed `confirm`
request executes. Execution issues one conditional `DELETE ... RETURNING` whose
WHERE clause carries every reviewed field and the exact raw proofs, so a
competing confirmation, proof change or edit makes it a deterministic no-op
(reported as stale). The returned row is verified against the card, with proofs
re-projected and re-digested, before anything is audited (`ledger.deleted`) or
reported. Deletes have no idempotency key, so an uncertain outcome (lost
connection, unexpected row) is indeterminate and never replayed.

Residual: the `proofs` equality in the WHERE clause relies on PostgREST
comparing the jsonb column to the serialized array; this is covered with mocks
only and must be confirmed against a live database.

## Ledger corrections

An admin's current `selected_ledger_correction` (`{ container_id, entry_id }`)
enables Tier 4 `add_correction`. A correction is a NEW, additional record: a
positive, confirmed entry linked to the selected confirmed contribution. It does
not replace or edit the original (the database freezes confirmed rows), is not a
negative adjustment and is not a reversal. The card summary, the Tier 4 tool
description and the system prompt all say so.

The model supplies only `amount` (a plain positive decimal, at most two decimal
places, in the workspace base currency) and `note` (10–500 trimmed characters).
It never supplies a currency, exchange rate, source, link, status or cycle.

Eligible source: confirmed, `contribution`, non-crypto, base currency with equal
original/base amounts, no cycle and no correction link, in an active
money-enabled **event** container, from an active non-proxy contributor whose
participation has money enabled. Pending, proof-uploaded, disputed, resolved,
expense, reversal and correction sources, recurring containers and cycle entries
are refused. (The ordinary HTTP correction does not link a cycle, so recurring
sources are excluded rather than recorded with a lossy link.)

The card binds the reviewed source (including confirmer and times) and the
exact new record. Approval creates a private token; a separate authenticated
typed `confirm` request executes. The ledger service first returns the stored
correction for a repeated key, then requires the fresh context to equal the
reviewed one, then inserts with the stable key `agent:<proposalId>`. A lost
unique-key race is verified and returned, not duplicated. An uncertain insert is
indeterminate and never replayed. The stored row is verified against the card
before anything is returned or audited (`ledger.corrected`). The result projects
only the correction; resulting totals are never computed or shown.

Residual: eligibility is read just before the INSERT without locking the source,
so a dispute raised in that window can still receive the correction. Closing it
atomically needs an RPC that locks and rechecks the source.

## Admin task confirmation

After an admin explicitly selects a completed task, send its task/container
pair in the current chat request:

```json
{
  "message": "Confirm completion of the selected task.",
  "selected_task_confirmation": {
    "container_id": "<container-uuid>",
    "task_id": "<task-uuid>"
  },
  "conversation_id": null
}
```

Only this request offers `admin_confirm_task`, with strict empty `{}` model
arguments. The server verifies the current active non-proxy admin, non-deleted
workspace and task, and active task-enabled container. Both event and recurring
containers are supported. An assignee must still have a non-deleted membership
in this workspace; unassigned tasks are supported. The stored completer can
differ from the assignee. This confirms an existing completed state.

The full Tier 3 card preserves every stored task field: title, description,
assignment, due date, completion details, notes, ordering, creator/timestamps,
deletion state and exact ordered proof metadata. Each proof contains its stored
workspace/task file path, name, size, MIME type, uploader and upload time.
References must use the existing scoped upload path and metadata shape;
signed/external URLs and unknown proof fields are rejected. Attachments and
text remain untrusted data. File contents are reviewed by the admin through
existing file access; this tool reads metadata and does not inspect the bytes.

The planned state sets `admin_confirmed_by` to the authenticated admin and
shows `admin_confirmed_at` and `updated_at` as `on_approval`. Existing notes,
proofs, completion state and assignment are preserved. Receipts replace those
markers with verified stored timestamps; the database update trigger can give
`updated_at` a different instant from `admin_confirmed_at`.

Approval uses the existing separate endpoint with an empty `{}` body. Fresh
service reads recheck eligibility and the reviewed task; a conditional UPDATE
matches every task field, including proofs, deletion, confirmation fields and
version. Changed attachments, notes, assignment or task/container state make
the card stale. Related workspace/admin/container/assignee checks are separate
from the task UPDATE, so concurrent related-row changes still need live
Postgres integration coverage and a broader transactional design decision.

The draft checks the eventual executed record against the existing 16 KiB
storage limit, including repeated proof metadata and the receipt. A task that
exceeds this limit must be confirmed through the task interface. Successful
execution requires the native `task.confirmed` audit and retains existing
best-effort assignee notifications, plus the agent's proposal/decision audits.
Duplicate approvals return the same result; transport, returned-state or
post-update audit uncertainty retains the execution claim and never retries
the mutation. Only an explicit successful zero-row UPDATE proves no change.

`selected_task` continues to select the caller's active task for Tier 2
progress. It does not select a completed task for admin confirmation. Chat
text, search candidates, earlier selections, historical cards and receipts
never restore either selection or approve an action. Status and follow-up
receipts remain scoped to the current authenticated admin and workspace.

## Profile updates

`update_my_profile` is offered to every active member. Its model arguments may
contain only `full_name`, `bio`, `country_of_residence`, `timezone`,
`preferred_language`, `push_enabled`, and `email_digest_enabled`. Avatar/file
changes, identity fields, roles, email, auth settings, and unknown fields are
rejected. Server code removes fields that already have the requested value; an
all-no-op request does not create a card.

The card is bound to the exact prior values of the fields that will change.
`before.updated_at` records the profile timestamp observed when the card was
created; it is informational:

```json
{
  "id": "<proposal-uuid>",
  "tool": "update_my_profile",
  "tier": 2,
  "summary": "Update your Kith account profile: timezone.",
  "parameters": { "timezone": "Africa/Lagos" },
  "before": {
    "timezone": "UTC",
    "updated_at": "<observed-profile-timestamp>"
  },
  "after": { "timezone": "Africa/Lagos" },
  "expires_at": "<server-generated-ISO-timestamp>"
}
```

Approval rereads the reviewed fields, then conditionally updates the live
profile only while every saved prior value still matches. A change to any
reviewed field makes the proposal stale. Background `last_seen_at` updates
and edits to other fields leave the card usable; those other fields are
preserved. The execution result contains only the approved `changes` and the
newly stored `updated_at` value.

## Contact deletion

`delete_contact` is offered only when the user explicitly selects one of
their account contacts for the current chat request:

```json
{
  "message": "Delete the selected contact.",
  "selected_contact_id": "<owned-contact-uuid>"
}
```

Clients obtain the ID from the existing account contacts endpoint. The server
rereads active membership and that exact caller-owned contact before offering
the tool. Missing contacts and contacts owned by another user both return
404 before the model runs. The model's arguments must be `{}`; contact IDs
in prose, old cards and receipts never supply a selection.

The card records the complete reviewed contact state:

```json
{
  "id": "<proposal-uuid>",
  "tool": "delete_contact",
  "tier": 2,
  "summary": "Delete the selected Kith account contact.",
  "parameters": { "contact_id": "<owned-contact-uuid>" },
  "before": {
    "id": "<owned-contact-uuid>",
    "type": "whatsapp",
    "value": "+2348012345678",
    "label": "Personal",
    "country_code": "+234",
    "is_primary": false,
    "is_verified": false,
    "verified_at": null,
    "created_at": "<stored-contact-ISO-timestamp>"
  },
  "after": { "deleted": true },
  "expires_at": "<server-generated-ISO-timestamp>"
}
```

Contact values and labels are untrusted display data. The account owner ID
is excluded from the card and bootstrap selection. Approval rereads every
reviewed field, then the existing contact service conditionally deletes only
the row whose ID, owner and complete saved state still match. Changed values,
labels, primary flags or verification state invalidate the card. A conditional
conflict deletes nothing. Missing rows invalidate the card and return 404.
The execution result is `{ "contact_id": "<owned-contact-uuid>", "deleted": true }`.
It describes the approved deletion, not a fresh lookup of account contacts.

The tool removes one account contact. Contact saving through `upsert_contact`
remains pending: its existing RPC can change primary flags on other contacts
and does not check saved approval state. That behavior needs its own guarded
design before the tool is exposed.

## Container archiving

`archive_container` is a Tier 3 admin proposal for one active or completed
container chosen by `selected_container_archive: { container_id }`, or resolved
by `select_target` (automatically only on an exact name). It takes no
arguments; the target is never a model argument.

- **Selection and card:** a fresh read requires an active non-proxy admin and a
  non-deleted container in the workspace whose status is `active` or
  `completed`. The snapshot holds the name, type, status, money/task flags and
  `updated_at`. The card's `after` is only `{ container_id, status: "archived" }`.
- **Revalidation:** the whole snapshot is compared again at approval. Any change,
  including a rename or a touch of `updated_at`, is `AGENT_PROPOSAL_STALE`.
- **Execution:** `archiveReviewedContainer` is one conditional update that also
  matches the approved `status` and `updated_at`. It needs no schema change.
  Zero matched rows prove nothing was written and map to a stale 409. Any error
  or unverifiable result is indeterminate and is not retried. A required
  `container.archived` audit (agent-initiated, with the proposal ID) follows the
  write; its failure is also indeterminate because the row is already archived.
- **Result:** the container ID, `archived` and the new `updated_at`.
- **Not included:** rename, complete, delete, settings changes, un-archiving and
  archiving cancelled or already archived containers.

## Member updates

`update_member` is a Tier 3 admin proposal that changes profile details of one
active workspace member chosen by `selected_member_update: { member_id }`, or
resolved by `select_target` (automatically only on an exact display name).

- **Allowlist:** `display_name` (2–80), `relationship_to_head`,
  `relationship_category` (`blood`, `marriage`, `in_law`, `friend`, `other`),
  `date_of_birth` (explicit `YYYY-MM-DD`) and `admin_notes`. Text fields and the
  birth date can be cleared with `null`.
- **Never editable by the agent:** role, admin status, `is_active`, `is_proxy`,
  `proxy_managed_by`, the account link, email and invitations. The HTTP route lets
  admins change some of these; the agent does not.
- **Targets:** any active, non-deleted member of the workspace, including proxies,
  linked accounts and the admin themselves. The snapshot reports `role`,
  `is_proxy` and `has_linked_account` (a flag only, never the user ID) so the card
  shows what kind of member is being edited. Deactivated members are not selectable.
- **Card:** `before` is the snapshot (current values and `updated_at`); `after` is
  `{ member_id, changes, updated_at: "on_approval" }`. Fields already holding the
  requested value are rejected, at least one change is required, and changes are
  stored in canonical field order.
- **Revalidation:** the whole snapshot, including role and link flag, is compared
  again at approval; any difference is `AGENT_PROPOSAL_STALE`.
- **Execution:** `updateReviewedMember` is one conditional update that also matches
  `is_active`, `updated_at` and `deleted_at IS NULL`. Zero matched rows prove
  nothing was written (stale 409). The changed columns are read back and compared.
  A required `member.updated` audit (`fields`, `agent_initiated`, `proposal_id`;
  never the values) and one `member_profile_audit` row per field (old and new
  value, `change_source: admin`, as the HTTP route writes) follow the write. Any
  error, mismatch, or failure of either record is indeterminate and is not
  retried. No schema change is needed.
- **Version note:** `workspace_members.updated_at` is bumped by any update to the
  row, so unrelated writes between review and approval make the card stale rather
  than risk overwriting a newer version.

## Participant updates

`update_participant` is a Tier 3 admin proposal that changes one existing
participant row of an active event or recurring container. The target comes only
from `selected_participant_update: { container_id, participant_id }`; the model
supplies only the fields to change.

- **Allowlist:** `money_enabled`, `tasks_enabled` (both directions), `role`
  (a display label, 80 characters) and `notes` (500); text can be cleared with
  `null`. **Never editable:** `exclude_from_public` (public exposure), the member,
  the container, targets, amounts and due dates, and anything about workspace
  authority. A participant role label never changes the member's workspace role;
  the card shows the unchanged workspace role beside it.
- **Rules (checked on the frozen snapshot):** a flag can only be turned on when
  the container feature is on. Money tracking cannot be turned off while the
  participant has confirmed or resolved ledger entries (the HTTP rule), and task
  tracking cannot be turned off while the participant has open assigned tasks
  (`pending`, `in_progress`, `overdue`; the agent adds this rule, the HTTP route
  has none). Unchanged values are rejected and at least one change is required.
- **Eligibility:** an active, non-deleted event or recurring container, and a
  participant whose workspace member is active and not deleted (proxies and
  admins included).
- **Card:** `before` is the exact current row plus container, `open_task_count`
  and `paid_entry_count`; `after` is the complete new row, including the unchanged
  `exclude_from_public`. The counts are frozen with the card, so a new task or
  ledger entry between review and approval makes it stale rather than risking a
  blocked change.
- **Execution:** `updateReviewedParticipant` re-reads the context and compares it
  with the card (a difference is a definite conflict), then writes only the
  changed columns in one conditional update that matches every reviewed column
  value (`container_participants` has no version column, so this value-based
  compare-and-set stands in for `updated_at`). Zero matched rows prove nothing was
  written. The returned row is compared with the planned row, then a required
  `container.participant_updated` audit (field names only, never the values)
  follows; any error, mismatch or audit failure afterwards is indeterminate and is
  not retried. No schema change is needed.
- **Not changed:** existing contributor targets, cycle targets and other
  participants. Turning money tracking on or off does not create or remove
  targets.

## Target setting

`set_target` is a Tier 4 admin proposal (approval, then the separate typed
`confirm` control) that replaces one participant's **base** contributor target in
the workspace base currency. The participant comes only from
`selected_participant_target: { container_id, participant_id }`; the model supplies
only `amount` and, if asked, `due_date`. It reuses the existing
`set_contributor_target_atomic` RPC and needs no schema change.

- **Input:** `amount` is positive with at most two decimals and fits
  `numeric(15,2)`; `due_date` is optional (`YYYY-MM-DD`, today or later by UTC
  date, or `null`). The currency is derived from the workspace and is never
  accepted from the model. Foreign-currency or crypto targets cannot be set or
  converted. A target identical to the stored one (amount, currency and due date)
  is rejected as a no-op. The "not in the past" check runs only when a card is
  drafted and again at execution, never when stored records are re-parsed.
- **Eligibility:** an active, non-deleted event or recurring container with money
  tracking on, and a money-enabled participant whose workspace member is active
  and not deleted (proxies included). The actor must be a current non-proxy admin.
- **Card:** `before` is the container, participant, workspace base currency, the
  stored current base target (`target_id`, amount, currency, due date, `set_at`)
  or `null`, and `generated_cycle_target_count`. `after` is the exact new target,
  the stored `previous_target` exactly as it is (a legacy foreign-currency target
  is shown as stored, never converted), a `scope` (`event_target` or
  `recurring_base_target`) and `existing_cycle_targets_unchanged`.
- **What it does not change:** the RPC supersedes and inserts only the
  `cycle_id IS NULL` row. For a recurring pool that base target is copied into
  cycles generated **after** the change; per-cycle target rows that already exist
  are untouched, and the card and receipt state how many there are. The tool never
  claims that an already-generated cycle target changed. Ledger entries,
  payments and amounts owed are unaffected. Cycle overrides are a separate tool
  (`override_cycle`, see [cycle overrides](#cycle-overrides)).
- **Execution:** `setReviewedTarget` re-reads the whole context and compares it
  with the card (a difference is a definite conflict), then calls the RPC. The RPC
  has no version token, so its own answer is certified afterwards: the new row must
  be the exact reviewed target authored by the reviewing admin (`cycle_id` null,
  current), and the row it superseded must be exactly the reviewed previous target
  (or none when none was reviewed). A reported unique violation wrote nothing and
  is a definite conflict. Anything else, including a race where another writer
  replaced the target inside the RPC, is indeterminate: a successful write that
  cannot be certified is audited as `outcome: unverified`, and the card is never
  retried. A required `container.target_set` audit follows a certified write.
- **Residual race:** because the RPC cannot compare-and-set, two admins writing
  the same participant's target in the same instant can both succeed; the loser's
  certification fails and its receipt is indeterminate, so nothing is claimed
  falsely. A strict DB-side check would need an RPC change that is not made here.

## Cycle overrides

`override_cycle` is a Tier 4 admin proposal (approval, then the separate typed
`confirm` control) that applies one override to **one existing upcoming or open
cycle** of an active recurring pool. The cycle (and, for member overrides, the
participant) come only from
`selected_cycle_override: { container_id, cycle_id, participant_id? }`; the model
supplies only `override_type`, `reason` and, for `adjust_target`, `amount`. It
uses the new transactional RPC `apply_cycle_override_atomic`, from the
approved schema patch (applied to
`migrations/001_schema.sql`; **not deployed**, and not validated against a local
Postgres here).

| `override_type` | Needs | Real effect | Rejected when |
|---|---|---|---|
| `pause_pool` | no participant selected | the cycle becomes `skipped`; its generated member targets and ledger entries are kept | any entry in the cycle is `confirmed` or `resolved` |
| `skip_member` | a participant with a current cycle target | that member's current target for the cycle is superseded and **not** replaced | the member has a `confirmed`/`resolved` entry in the cycle |
| `adjust_target` | a participant with a current cycle target | that target is superseded and replaced by `amount` in the workspace base currency, with the **same due date** | the amount equals the stored base-currency target (no-op) |

- **Input:** `reason` is required (1-500 trimmed characters, no control or lone
  surrogate characters) and is stored on the override row and shown on the card.
  `amount` is positive with at most two decimals, required for `adjust_target`
  and rejected otherwise. The currency is derived from the workspace and is never
  accepted from the model. The model cannot supply a member, cycle, pool or
  currency. Foreign-currency overrides are unavailable.
- **Eligibility:** a current non-proxy admin; an active, non-deleted recurring
  container; a cycle of that container in `upcoming` or `open` status. For member
  overrides: a money-enabled participant whose workspace member is active and not
  deleted, who has a **current target row for that cycle** (the tool never
  creates a target for a cycle that has none). A legacy foreign-currency previous
  target is shown as stored and may be adjusted. `adjust_target` is allowed even
  when the member has paid.
- **Card:** `before` is the container, the cycle (number, dates, status and the
  cycle-wide paid-entry count) and the participant with the exact current cycle
  target and the member's paid-entry count. `after` states the override type, the
  cycle status before and after, the `previous_target` exactly as stored, the
  `new_target` (adjust only), the reason and an `effect`
  (`cycle_skipped_member_targets_kept`, `member_target_removed` or
  `member_target_replaced`).
- **What it does not change:** the base target (use `set_target`), ledger entries,
  payments, other cycles and other members. A pause does not remove or alter the
  cycle's generated member targets. The card never claims a generated target
  changed unless it is the one superseded or replaced. Pausing is not reversible
  through the agent or the API.
- **Execution:** `applyReviewedCycleOverride` re-reads the whole context and
  compares it with the card (a difference is a definite conflict), then calls the
  RPC with the reviewed cycle status and reviewed target id. In one transaction the
  RPC locks actor, container, cycle, participant and target rows, re-checks the
  expected status, target id and paid-entry rules, performs the cycle flip or the
  supersede/replace and inserts the `pool_cycle_overrides` row. `applied: false`
  with a known reason wrote nothing and is a definite conflict. A successful answer
  is certified against the card (override, cycle, superseded and replacement rows,
  authorship, amounts, due date); a result that cannot be certified is audited as
  `outcome: unverified`, is indeterminate and is never retried. A required
  `cycle.override_applied` audit (target `container_cycle`) follows a certified
  write.
- **Existing behaviour that is unchanged:** the HTTP `overrideCycle` still only
  stores an override row (and pauses). `generateCycles` reads overrides only when it
  creates a new cycle, so a stored `skip_member`/`adjust_target` row never changed
  an existing cycle before; this tool changes the target rows directly instead.
- **Tests:** validator, service-boundary, proposal-lifecycle, scripted-loop, JSON
  and SSE route, and loop-check suites run in the unit project. The RPC's row
  locking and rollback are covered by
  `tests/integration/database/cycle-override-atomic.test.js`, which needs real
  Postgres and has **not been run**.

## Batch participant additions

`add_participants_batch` is a Tier 3 admin proposal that adds up to 10 explicitly
selected members to one active container (event or recurring pool). It is a
separate tool beside `add_participants`, whose single-member card is unchanged.
The container and members come only from
`selected_participant_additions: { container_id, member_ids: [1..10 distinct] }`;
the model supplies one `participants` entry per selected member and nothing else.

- **Per-member input:** `workspace_member_id`, optional `money_enabled` and
  `tasks_enabled` (default false; each needs the container feature on), optional
  `role` (a free-text display label, 80 characters) and `notes` (500). Targets,
  amounts and due dates are not available; use a separate approved target tool.
  `exclude_from_public` is not settable and is always false.
- **A participant role label never changes workspace authority.** It is stored on
  `container_participants.role` only. The card shows each member's existing
  workspace role beside the label.
- **Exact coverage:** the entries must cover the selected members exactly once.
  Omitted, extra, substituted or duplicated members are rejected. Rows are stored
  in the reviewed selection order whatever order the model used.
- **Eligibility:** active, non-deleted members of the workspace (proxies and
  admins included) and an active, non-deleted event or recurring container. If any
  selected member already participates, the whole selection is rejected rather
  than silently skipped.
- **Card:** `before` is the container and member snapshot with versions; `after`
  lists every new row with a participant ID derived from the proposal ID and the
  member ID, the adder, `exclude_from_public: false` and `added_at: "on_approval"`.
  The record-size guard checks the worst-case stored receipt (the card is held
  three times: parameters, after and result), so a 10-member card with long names,
  roles and notes can be refused as too large.
- **Revalidation:** the container, workspace, actor and every member snapshot are
  re-read in the same order at approval; any difference, or a member that now
  participates, is `AGENT_PROPOSAL_STALE`.
- **Execution:** `addReviewedParticipantBatch` re-reads eligibility, then does one
  multi-row insert (`ignoreDuplicates`) with a shared `added_at`. Zero rows written
  is a definite conflict. A partial write (a concurrent insert between the check
  and the write) is audited for the rows written and left indeterminate, never
  repaired or retried. Every returned row is compared with the plan, then a
  required `container.participants_added` audit follows; failure at that point is
  indeterminate. No targets are created and no schema change is needed.

## Container updates

`update_container` is a Tier 3 admin proposal that changes settings on one
active container chosen by `selected_container_update: { container_id }`, or
resolved by `select_target` (automatically only on an exact name). The model
supplies only the fields the admin asked to change; the target is never a model
argument.

- **Allowlist:** `name` (2–100), `subtitle`, `description` (clearable),
  `public_show_names`, and `enable_money` / `enable_tasks` set to `true`. Events
  only: `event_date`, `event_type`, `event_type_category`. Recurring pools only:
  `recurrence_end`, `carry_forward_unpaid`. `budget_target` is base-currency only
  (`null` clears it; money tracking must be on). The server sets
  `budget_currency` to the workspace base currency and shows it on the card; a
  budget already held in another currency cannot be changed here.
- **Never editable by the agent:** cover photos (uploads), the public link or
  token, `budget_currency` as a model field, status changes, and turning
  `enable_money` or `enable_tasks` off. Disabling tracking is excluded because
  the ledger insert path does not lock the container row, so a race-free
  ledger-entry guard is not possible from the agent's files.
- **Selection and card:** a fresh read requires an active non-proxy admin and an
  `active`, non-deleted container; the snapshot holds the editable fields, the
  workspace base currency and `updated_at`. `before` is that snapshot and
  `after` is `{ container_id, changes, updated_at: "on_approval" }`. Fields
  that already hold the requested value are rejected, and at least one change is
  required.
- **Clock-dependent rule:** `recurrence_end` must not precede the pool start
  (pure schema rule) and must not be in the past (checked at draft, at approval
  and in the service only, so stored cards still re-parse after the date passes;
  at approval it is `AGENT_PROPOSAL_STALE`).
- **Revalidation:** the whole snapshot, including the base currency, is compared
  again at approval; any difference is `AGENT_PROPOSAL_STALE`.
- **Execution:** `updateReviewedContainer` is one conditional update that also
  matches `status = active`, `updated_at` and `deleted_at IS NULL`; it needs no
  schema change (`containers_updated_at` bumps the version on every update). Zero
  matched rows prove nothing was written (stale 409). The changed columns are read
  back and compared; any error or mismatch is indeterminate and is not retried. A
  required `container.settings_changed` audit (`fields`, `agent_initiated`,
  `proposal_id`) follows the write; its failure is also indeterminate.
- **Result:** the container ID, the applied `changes` and the new `updated_at`.
- **Note:** turning on `enable_money` or `enable_tasks` only flips the flag, as
  the HTTP route does; participants keep their own per-person flags.

## Task reassignment

`reassign_task` is a Tier 3 admin proposal that moves one task to one member.
Both come from `selected_task_reassignment: { container_id, task_id,
assignee_id }`, or from `select_target` (`query` names the task, `member_query`
the new assignee; both required). It takes no arguments.

- **Eligibility:** a fresh read requires an active non-proxy admin; an active,
  task-enabled container; an unconfirmed `pending` or `overdue` task in it; and a
  new assignee who is an active workspace member participating in the
  container with tasks enabled and who is not already the assignee. A **proxy
  member qualifies** (decided by the maintainer for this tool; the ordinary route
  never restricted it, and `create_task` keeps its own, separate rule); the card
  shows `is_proxy`. Proxies receive the existing in-app `task_assigned`
  notification only, as `notification.service` already limits them. Started,
  completed or confirmed tasks, unassigning and other fields are unavailable.
- **Card:** binds the container, the task (title, status, current assignee,
  `updated_at`) and the new assignee with their participant record; `after` is
  `{ task_id, assigned_to }`. The whole snapshot is compared again at approval.
- **Execution:** `reassignReviewedTask` re-checks the assignee's participation
  (a removed participant is a definite conflict), then performs one conditional
  update that also matches the approved status, previous assignee and
  `updated_at`, so a task changed after review is never silently reassigned.
  Zero matched rows prove nothing was written (stale 409). Any error or
  unverifiable result is indeterminate and is not retried. A required
  `task.reassigned` audit (agent-initiated, with previous and new assignee)
  follows the write, and the assignee is notified best-effort afterwards.
- **Limit:** the participant re-check and the update are separate statements, so a
  participant removed in that instant could still receive the task, as with the
  ordinary route; a database function would be needed to close it.

## Bulk task creation

`bulk_create_tasks` is a Tier 3 admin proposal that creates an explicit list of new
tasks in one active task-enabled event or recurring container as an **opt-in atomic
batch**. It is a separate tool beside `create_task` (unchanged) and is *not* the
ordinary bulk endpoint: that endpoint keeps its per-row partial success
(`created`/`failed`); this tool never reports or produces a partial result.
The container and the people tasks may be assigned to come only from
`selected_task_bulk_creation: { container_id, assignee_ids?: [0..10 distinct] }`;
the model supplies `tasks: [1..50 entries]` and nothing else.

- **Per-task input:** `title` (1–200, trimmed), optional `description` (2,000),
  optional explicit `due_date` (`YYYY-MM-DD`, or null) and optional `assignee_id`.
  An `assignee_id` must be one of the selected assignees; asking for anyone else
  needs a new selection. Status, creator, ID, proofs, completion/admin fields and
  custom sort order are not settable. Each task's list position is its
  `sort_order`, as in the ordinary bulk endpoint.
- **Eligibility:** the container rules of `create_task`. Every selected assignee is
  an active, non-deleted, **non-proxy** workspace member (member or admin; unlinked
  records are fine) who participates in the container with `tasks_enabled`. Proxies
  stay excluded here, as for `create_task`; `reassign_task` is the tool that may
  give a task to an active proxy participant.
- **Card:** `before` is the workspace, authenticated admin, container and
  assignee snapshot with versions. `after` lists every task in order with its fixed
  UUID (derived from the proposal ID and the list index, so it is known before
  approval), assignee, due date, `status: "pending"`, empty proofs, null
  completion/admin fields, the real creator, `sort_order` and
  `created_at`/`updated_at: "on_approval"`. Counts are not model input: the task
  count is the length of `after.tasks` (also the `created_count` in the audit) and
  every assignment is shown per row.
- **Size bound:** the stored record holds the card three times (parameters, after
  and result) and is limited to 16 KiB, so in practice about 10 short tasks fit
  (roughly 1.2 KiB per task). A card whose worst-case record is too large is
  rejected with a validation error **before any mutation**, and one approval is
  never silently split into several batches. The validator itself accepts up to 50
  entries; raising the practical bound needs a decision about the shared record
  limit, which this tool does not change. The model argument limit (8,000
  characters) also applies.
- **Revalidation:** the workspace, admin, container and every assignee snapshot
  are re-read in the same order at approval; any difference is
  `AGENT_PROPOSAL_STALE`.
- **Execution:** `bulkCreateTasks` with a `reviewedCreation` argument runs the
  reviewed path (calls without it keep the ordinary partial-success behavior).
  It re-reads eligibility, compares it with the reviewed context (any difference is
  a definite conflict), then performs **one multi-row `INSERT`**, a single SQL
  statement, so every task is created or none is. No schema change or database
  function is needed because the row IDs are fixed in advance. Every returned row
  is compared column by column with the plan and one shared timestamp; anything
  that cannot be certified, a transport error or a primary-key conflict is
  indeterminate and retained, never replayed, so a task can never be duplicated.
  The deterministic IDs let a receipt locate exactly the tasks that were meant to
  exist. One required `task.bulk_created` audit (count, task IDs, proposal ID)
  follows; failure at that point is indeterminate. Assigned members are then
  notified best-effort, one deduplicated in-app notification per assigned task
  (`task_assigned:<task-id>`).
- **Receipt:** `status` carries `container_id` and the ordered `task_ids`, which
  must equal the IDs derived from the proposal; an executed receipt carries every
  created task and is checked against the stored card.

Out of scope: proxies as assignees, status or sort-order overrides, uploads/proofs,
templates, splitting or paging a list across approvals, and any partial-success
mode.

## Task status overrides

`override_task_status` is a Tier 4 admin proposal (approval, then the separate typed
`confirm` control) that forces **one existing task** to a requested status. The
container and task come only from
`selected_task_status_override: { container_id, task_id }`; the model supplies only
`status` and, optionally, `note`. It is not the task owner updating their own
progress (`update_task`), not admin confirmation (`admin_confirm_task`) and not
reassignment or deletion.

- **Input:** `status` is `pending`, `in_progress`, `completed` or `cancelled`
  (`overdue` is time-derived and not requestable, although a task may be moved
  *out of* `overdue`). `note` is optional (1–500 trimmed characters, no control or
  lone surrogate characters): omitted keeps the stored completion note, `null`
  clears it and text replaces it, whatever the new status. The resolved note is
  shown on the card. A request for the status the task already has is rejected as a
  business rule, so a note-only change is not supported. The model cannot supply a
  task, container, member, timestamp, confirmation or proof field.
- **Eligibility:** a current non-proxy admin; an active, non-deleted container with
  task tracking enabled; a non-deleted task of that container (tasks have no
  workspace column, so the workspace-scoped container is the scope check).
- **Card:** `before` is the container (with its version) and the exact stored task:
  status, assignee, completion time/completer/note, admin confirmation
  time/confirmer/note, the **number** of proofs and `updated_at`. `after` states
  every field the transition leaves behind:
  - entering `completed`: `completed_at` is `"on_approval"` and `completed_by` is
    the acting admin; the real time is the execution time, never a reviewed or stored
    one;
  - any other status: `completed_at` and `completed_by` are cleared, so no stale
    completion timestamp survives;
  - the admin confirmation (`admin_confirmed_at`, `admin_confirmed_by`,
    `admin_note`) is **always cleared**, because an override is never a
    confirmation and a confirmation of a completion that no longer stands must not
    survive;
  - an `effect` summarises `completion` (`set`, `cleared`, `unchanged`),
    `admin_confirmation` (`cleared`, `unchanged`), the unchanged `proof_count` and
    `proofs: "unchanged_unverified"`.
- **Proofs:** never read as content, changed, opened or treated as verified. The
  card shows only how many exist; completing a task does not verify them.
- **Execution:** `overrideReviewedTaskStatus` re-reads the whole context and compares
  it with the card (a difference is a definite conflict), then performs **one
  conditional `UPDATE`** that matches the reviewed status, `updated_at` and every
  completion/confirmation column. Zero matched rows prove nothing was written and
  are a definite conflict. The returned row is rebuilt from known fields only and
  certified against the card (`completed_at` must be exactly this execution's time
  when completed, and `updated_at` must have moved forward; the `tasks_updated_at`
  trigger sets `updated_at` from the database clock, so it is never compared with the
  application clock); anything else, a transport error or a failed required audit is
  indeterminate and never replayed. A required `task.status_overridden` audit
  (target `task`; previous/new status, completion and confirmation effects, proof
  count, proposal ID) follows. No notification is sent. No schema change is needed.
- **Existing behaviour that is unchanged:** the ordinary admin route
  (`overrideTaskStatus`) still never clears completion or confirmation fields,
  stamps completion only when completing and writes no audit; it is out of scope
  here. Moving a confirmed task through that route can leave a stale confirmation,
  which this tool never does.
- **Receipt:** `status` carries `container_id` and `task_id`; an executed receipt
  carries the resulting task and is checked against the stored card.
- **Tests:** validator, service-boundary, proposal-lifecycle (including the typed
  confirmation flow), scripted-loop, JSON and SSE route, and loop-check suites run in
  the unit project. The single conditional update's row-level atomicity needs live
  integration coverage that has **not been run**.

## Container completion

`complete_container` is a Tier 4 admin proposal (approval, then the separate typed
`confirm` control) that completes **one active container**. The container comes only
from `selected_container_completion: { container_id }`; the model supplies at most
`outcome_details`. It is not archiving, updating or deleting a container, and it is
not closing the container's work: completion changes the container's own status and
nothing underneath it.

- **Input:** `outcome_details` is optional (1–2000 trimmed characters, no control or
  lone surrogate characters; the ordinary route allows 5000, but 2000 keeps the card,
  the stored proposal and the receipt inside the 16 KiB record, and a card that would
  not fit is rejected before it is saved). The model cannot supply a container,
  member, file, timestamp, milestone, recipient or any other field. **Outcome files
  cannot be added**: there is no upload step, and `outcome_files` is never read into
  the card or written.
- **Eligibility:** a current non-proxy admin and an active, non-deleted container of
  the workspace that carries no completion data (`completed_at`, `outcome_details`
  and `outcome_files` all empty). Completed, archived, cancelled or deleted
  containers, and containers that already carry completion data, are not eligible.
  Recurring containers can be completed, as on the ordinary route.
- **Card:** `before` is the container (with its version) and three **server-counted**
  figures: participants who will be notified, tasks still open
  (`pending`/`in_progress`/`overdue`, not deleted) and contributions still unsettled
  (`pending`/`proof_uploaded`/`disputed`). `after` states the container as
  `completed` with `completed_at: "on_approval"` (the real time is the execution
  time), the outcome details, `outcome_files: "unchanged"`, the milestone that will be
  created (`"<name> completed"`, type `custom`, dated at execution, described by the
  outcome details when given, created by the acting admin, with an ID fixed by the
  proposal ID), the notification (`container_completed`, recipient count) and
  `left_unchanged`: the open-task and unsettled-entry counts with tasks, ledger
  entries and participants all `unchanged`. Completion **does not close, cancel,
  confirm or resolve** any task, contribution or participant; the card says so.
  Because the counts are part of `before`, a change in any of them before
  confirmation makes the card stale (conservative; a new card is then needed).
- **Execution:** `completeReviewedContainer` re-reads the whole context and compares
  it with the card (a difference is a definite conflict), then performs **one
  conditional `UPDATE`** matching the reviewed status, `updated_at`, `deleted_at` and
  the still-empty `completed_at` and `outcome_details`. Zero matched rows prove
  nothing was written and are a definite conflict. The returned row is certified
  (`completed_at` must be exactly this execution's time, the outcome details must
  match and `updated_at` must have moved forward; the `containers_updated_at` trigger
  sets `updated_at` from the database clock, so it is never compared with the
  application clock). Anything else, a transport error or a failed **required**
  `container.completed` audit (target `container`; previous status, milestone ID,
  the three counts, proposal ID) is indeterminate and never replayed; in that case no
  milestone or notification is attempted.
- **Best-effort follow-ups:** only after the certified change and the audit, the
  milestone is inserted with its fixed ID and the participants are notified, as on the
  ordinary route (notifications go to every participant row). Neither can fail or undo
  the completion. The receipt reports the milestone as `created` only when the insert
  returned the planned row, otherwise `unconfirmed`, and **never claims delivery** of
  notifications; failures are logged.
- **Existing behaviour that is unchanged:** the ordinary admin route
  (`completeContainer`) still overwrites the outcome fields and accepts files, awaits
  notifications unguarded and only logs a milestone failure; it is out of scope here.
- **Receipt:** `status` carries `container_id`; an executed receipt carries the
  container, completion/update times, outcome details and the milestone ID and
  outcome, and is checked against the stored card. No schema change is needed.
- **Tests:** validator, service-boundary, proposal-lifecycle (including the typed
  confirmation flow), scripted-loop, JSON and SSE route, and loop-check suites run in
  the unit project. The conditional update's row-level atomicity needs live
  integration coverage that has **not been run**.

## Container deletion

`delete_container` is a Tier 4 admin proposal (approval, then the separate typed
`confirm` control) that **soft-deletes one container**. The container comes only from
`selected_container_deletion: { container_id }`; the model supplies **no arguments**
(no reason, force, hard-delete, cascade, timestamp or notification option). It is not
archiving or completing a container, and nothing is removed permanently.

- **Eligibility:** a current non-proxy admin and a non-deleted container of the
  workspace in any status (as on the ordinary route). **Paid-entry restriction:** if
  any ledger entry of the container is `confirmed` or `resolved` the container cannot
  be deleted (business rule). The paid count is read **last** in the context read, as
  close as possible to the write, and again at execution.
- **Card:** `before` is the container (with its version) and server-counted figures:
  participants, non-deleted tasks, ledger entries, how many entries are unsettled
  (`pending`/`proof_uploaded`/`disputed`) and a `paid_entry_count` that is always `0`.
  `after` states the effect exactly: `deleted_at` is `"on_approval"` (the real time is
  the execution time), the container's status is unchanged, `deletion: "soft_delete"`,
  `visibility: "hidden_from_normal_views"`, `restore: "existing_admin_restore"`
  (the existing admin restore route), `notification: "none"`, and a `preserved` block
  with the real counts and `participants`, `tasks`, `ledger_entries`, `proofs` and
  `audit_history` all `preserved`. Historical ledger and audit data are never changed.
- **Execution:** `deleteReviewedContainer` re-reads the whole context (including the
  paid-entry restriction) and compares it with the card (a difference, or lost
  eligibility, is a definite conflict), then performs **one conditional `UPDATE`** of
  `deleted_at` (and `updated_at`) matching the reviewed status, `updated_at` and a
  still-null `deleted_at`. Zero matched rows prove nothing was written and are a
  definite conflict. The returned row is certified (`deleted_at` must be exactly this
  execution's time, the status unchanged and `updated_at` must have moved forward; the
  `containers_updated_at` trigger sets `updated_at` from the database clock, so it is
  never compared with the application clock). Anything else, a transport error or a
  failed **required** `container.deleted` audit (target `container`; previous status,
  the four counts, proposal ID) is indeterminate and never replayed. No notification,
  milestone or other side effect is attempted, and tasks, entries, participants and
  proofs are never touched.
- **Known limitation:** the paid-entry check and the update are separate statements, so
  a ledger entry confirmed in the instant between them is not prevented (the ordinary
  route has the same window). Closing it needs a database-side guard (RPC or trigger),
  which is not part of this slice; no schema change was made.
- **Existing behaviour that is unchanged:** the ordinary admin route
  (`deleteContainer`) does not read the container first, does not scope its update to
  the reviewed version and does not require its audit; it is out of scope here.
- **Receipt:** `status` carries `container_id`; an executed receipt carries the
  container, its unchanged status and the deletion/update times, and is checked against
  the stored card.
- **Tests:** validator, service-boundary, proposal-lifecycle (including the typed
  confirmation flow), scripted-loop, JSON and SSE route, and loop-check suites run in
  the unit project. The conditional update's row-level atomicity needs live
  integration coverage that has **not been run**.

## Participant removal

`remove_participant` is a Tier 4 admin proposal (approval, then the separate typed
`confirm` control) that **removes one participant from one container**. The pair comes
only from `selected_participant_removal: { container_id, participant_id }`; the model
supplies **no arguments** (no member, reason, force, notification or keep-history
option). It is not editing a participant's flags or role and not deleting the workspace
member: the person stays a workspace member and nobody is notified.

- **Eligibility:** a current non-proxy admin, a non-deleted container of the workspace
  in any status and a participant of that container (as on the ordinary route). The
  member's own state (inactive, proxy, admin) is shown but never blocks. **Paid-entry
  restriction:** if the participant has any `confirmed` or `resolved` ledger entry in
  this container they cannot be removed (business rule). The paid count is read
  **last** in the context read, as close as possible to the write, and again at
  execution.
- **Card:** `before` is the participant (member, role, tracking flags, added time), the
  container (with its version) and server-counted effects: unsettled entries
  (`pending`/`proof_uploaded`/`disputed`) of that contributor in this container, open
  tasks assigned to them, their **target-history records** and **cycle carry-forward
  records**, and a `paid_entry_count` that is always `0`. Free-text notes are never part
  of the card. `after` states the effect exactly: the participant record is `removed`,
  `member_account: "unchanged"`, `notification: "none"`, a `preserved` block (the real
  unsettled-entry and open-task counts; ledger entries, tasks and audit history all
  `preserved`) and a `deleted_with_participant` block with the target and carry-forward
  counts and `irreversible: true`.
- **What is deleted with the participant:** the participant row is hard-deleted (as on
  the ordinary route). The database cascades that delete to the participant's
  `contributor_targets` and `cycle_carry_forwards` rows, so their target history and
  carry-forward records are permanently lost. The card shows these counts instead of
  hiding them. Ledger entries have no foreign key to the participant and stay, and tasks
  and audit history are never touched.
- **Execution:** `removeReviewedParticipant` re-reads the whole context (including the
  paid-entry restriction and every count) and compares it with the card (a difference,
  or lost eligibility, is a definite conflict), then performs **one conditional
  `DELETE`** matching the reviewed id, container, member, flags, role (`IS NULL` when
  role-less) and added time. Zero matched rows prove nothing was deleted and are a
  definite conflict. The returned row must name the reviewed participant, container and
  member. Anything else, a transport error or a failed **required**
  `container.participant_removed` audit (target `container`; participant and member IDs,
  the four counts, proposal ID) is indeterminate and never replayed.
- **Known limitations:** the paid-entry check and the delete are separate statements, so
  an entry confirmed in the instant between them is not prevented (the ordinary route
  has the same window); closing it needs a database-side guard, which is not part of
  this slice and no schema change was made. The table has no version column, so the
  conditional delete compares the reviewed columns; the free-text notes are not compared.
- **New audit action:** `container.participant_removed` (additive constant and label). The
  ordinary route writes no audit; it is unchanged.
- **Receipt:** `status` carries `container_id` and `participant_id`; an executed receipt
  carries the container, participant and member IDs and is checked against the stored
  card.
- **Tests:** validator, service-boundary, proposal-lifecycle (including the typed
  confirmation flow), scripted-loop, JSON and SSE route, and loop-check suites run in
  the unit project. The conditional delete's row-level atomicity and the real cascade
  need live integration coverage that has **not been run**.

## Member deletion

`delete_member` is a Tier 4 admin proposal (approval, then the separate typed `confirm`
control) that **removes one member from the workspace with the ordinary route's soft
delete**. The member comes only from `selected_member_deletion: { member_id }`; the model
supplies **no arguments**. There is no `force`, hard-delete, notify, role or reason option
and no argument that could select one. It is not editing a member, changing a role,
removing a container participant or deleting a task.

- **Eligibility:** a current non-proxy admin and a non-deleted member of the same
  workspace in any state (inactive, proxy and admin members are all selectable). **Last
  active admin:** an active admin cannot be removed when no *other* active, non-deleted
  admin exists (same definition as the ordinary route's `assertNotLastActiveAdmin`); the
  context schema cannot represent such a member. The count is read **last**, as close as
  possible to the write, and again at execution. **Self-removal:** the acting admin
  cannot remove themselves through the agent (a deliberate difference from the ordinary
  route), because that would end the very session that confirms and audits the action.
- **Card:** `before` is the member (name, role, proxy and active flags, whether a login
  is linked, version) and server-counted effects: other active admins, container
  participations, open assigned tasks, unsettled and paid ledger entries and managed
  proxies. `after` states the effect exactly: `deletion: "soft_delete"`,
  `hard_delete: "not_performed"`, workspace access revoked, a `preserved` block (the real
  counts; participations, tasks, ledger entries and audit history all `preserved`), a
  `member_removed` notification with `recipient_count` 1 only when the member has a linked
  account and mode `best_effort_after_removal`, and `membership_cache:
  "invalidation_requested"`. Paid entries do not block a soft delete (as on the ordinary
  route) and are shown as a preserved count.
- **Execution:** `deleteReviewedMember` re-reads the whole context (including the
  last-admin protection and every count) and compares it with the card (a difference, or
  lost eligibility, is a definite conflict), then performs **one conditional `UPDATE`**
  setting only `deleted_at` (execution time) and `is_active = false`, matching the
  reviewed id, workspace, role, proxy flag, active flag, `updated_at` and
  `deleted_at IS NULL`. Zero matched rows prove nothing was written and are a definite
  conflict. The returned row must name the reviewed member, role and linked-account
  state, carry the exact `deleted_at`, and show `updated_at` moved forward (the database
  trigger sets it from the database clock, so it is never compared with the app clock).
  Anything else, a transport error or a failed **required** `member.removed` audit
  (existing action; target `workspace_member`; previous role and state, the counts,
  proposal ID, `deletion: "soft"`) is indeterminate and never replayed.
- **Follow-ups (best effort):** only after the certified change, the member is sent the
  `member_removed` notification (only when a login is linked) and their cached membership
  is invalidated. Failures are logged and never change the result. The cache layer cannot
  confirm invalidation (it fails open; entries live at most 30 seconds), so the receipt
  says `invalidation_requested`, never "invalidated", and delivery is never claimed.
- **Known limitations:** the last-admin check and the update are separate statements, so
  two admins removing each other in the same instant could both pass (the ordinary route
  has the same window); closing it needs a database-side guard, which is not part of this
  slice and no schema change was made. The version check uses the trigger-maintained
  `workspace_members.updated_at`, so background activity that touches the row can make a
  card stale (a safe failure: a fresh card is needed).
- **Receipt:** `status` carries `member_id`; an executed receipt carries `member_id`,
  `is_active: false`, `deleted_at`, `updated_at` and `membership_cache` and is checked
  against the stored card.
- **Tests:** validator, service-boundary, proposal-lifecycle (including the typed
  confirmation flow), scripted-loop, JSON and SSE route, and loop-check suites run in the
  unit project. The conditional update's row-level atomicity needs live integration
  coverage that has **not been run**.

## Task deletion

`delete_task` is a Tier 4 admin proposal (approval, then the separate typed `confirm`
control) that **deletes one task with the ordinary route's soft delete**. The task comes
only from `selected_task_deletion: { container_id, task_id }`; the model supplies **no
arguments**. There is no `force`, hard-delete, notify, reason or file option and no
argument that could select one. It is not editing a task, changing its status or
assignee, removing a single proof file, or deleting a container, member or milestone.

- **Eligibility:** a current non-proxy admin, a non-deleted workspace and container (any
  container status), and a task of that container that is not already deleted in any
  status (pending, in progress, completed, overdue or cancelled; assigned or not; confirmed
  or not). Tasks carry no workspace column, so the workspace-scoped container is the
  scope check.
- **Card:** `before` is the container (name and status) and the task (title, assignee ID,
  status, due date, completion and confirmation times, version) with the **real
  attachment count**: the number of stored proofs, counted by the server. File names and
  paths never enter the card. `after` states the effect exactly: `deletion:
  "soft_delete"`, `hard_delete: "not_performed"`, `visibility:
  "hidden_from_task_views"`, `attachments` with the count and `files:
  "retained_in_storage"`, status and completion `unchanged`, ledger entries `unchanged`,
  audit history `preserved` and `notification: "none"`.
- **Execution:** `deleteReviewedTask` re-reads the whole context (admin, workspace,
  container, task and attachment count) and compares it with the card (any difference, or
  lost eligibility, is a definite conflict), then performs **one conditional `UPDATE`**
  setting only `deleted_at` (execution time), matching the reviewed task ID, container,
  status, assignee (`IS NULL` when unassigned), `updated_at` and `deleted_at IS NULL`.
  Zero matched rows prove nothing was written and are a definite conflict. The returned
  row must name the reviewed task and container, carry the exact `deleted_at` and show
  `updated_at` moved forward (a database trigger sets it from the database clock, so it is
  never compared with the app clock). Anything else, a transport error or a failed
  **required** `task.deleted` audit (a new action; target `task`; container, previous
  status, whether it was assigned, attachment count, proposal ID, `deletion: "soft"`)
  is indeterminate and never replayed.
- **Not touched:** the stored proofs, the files in storage, the task's status and
  completion, ledger entries and every other table. Nobody is notified (as on the ordinary
  route). The ordinary route has no restore path, so the card says "retained", never
  "recoverable".
- **Known limitation:** the version check uses the trigger-maintained `updated_at`, so any
  concurrent change to the task (including a proof upload) makes the card stale, which
  fails safe: a fresh card is needed.
- **Receipt:** `status` carries `container_id` and `task_id`; an executed receipt carries
  `task_id`, `container_id`, `deleted_at` and `updated_at` and is checked against the
  stored card.
- **Tests:** validator, service-boundary, proposal-lifecycle (including the typed
  confirmation flow), scripted-loop, JSON and SSE route, and loop-check suites run in the
  unit project. The conditional update's row-level atomicity needs live integration
  coverage that has **not been run**.

## Milestone deletion

`delete_milestone` is a Tier 4 admin proposal (approval, then the separate typed `confirm`
control) that **deletes one milestone with the ordinary route's soft delete**. The milestone
comes only from `selected_milestone_deletion: { milestone_id }`; the model supplies **no
arguments**. There is no `force`, hard-delete, notify, reason or photo option and no
argument that could select one. It is not creating or editing a milestone, changing the
timeline, or deleting a container, member or task; no other milestone tool is added.

- **Eligibility:** a current non-proxy admin, a non-deleted workspace and a milestone of
  that workspace that is not already deleted (any type). The milestone is read with the
  existing metadata-only milestone detail read (the same one behind `get_milestone`).
- **Card:** `before` is the milestone's title, date, type and created/updated times. The
  description is deliberately left off the card (user text of up to 2,000 characters; any
  edit moves the version, so a changed milestone still makes the card stale). The existing
  detail read does not include photos, so the card shows **no photo count** and only says
  `photos: "left_in_place"`. `after` states the effect exactly: `deletion: "soft_delete"`,
  `hard_delete: "not_performed"`, `visibility: "hidden_from_timeline_and_dashboard"`,
  `containers: "unchanged"` (a completed container whose completion created this milestone
  is not touched), `audit_history: "preserved"` and `notification: "none"`.
- **Execution:** `deleteReviewedMilestone` re-reads the whole context (admin, workspace,
  milestone) and compares it with the card (any difference, or lost eligibility, is a
  definite conflict), then performs **one conditional `UPDATE`** setting only `deleted_at`
  (execution time), matching the reviewed milestone ID, workspace, `updated_at` and
  `deleted_at IS NULL`. Zero matched rows prove nothing was written and are a definite
  conflict. The returned row must name the reviewed milestone and workspace, carry the exact
  `deleted_at` and show `updated_at` moved forward (a database trigger sets it from the
  database clock, so it is never compared with the app clock). Anything else, a transport
  error or a failed **required** `milestone.deleted` audit (a new action; target
  `milestone`; proposal ID, `deletion: "soft"`, milestone type and date, never the title or
  description) is indeterminate and never replayed.
- **Not touched:** the stored photos and the files in storage, containers, ledger entries
  and every other table. Nobody is notified (as on the ordinary route). The ordinary route
  has no restore path, so the card says "left in place", never "recoverable". The ordinary
  `DELETE /milestones/:milestoneId` route is unchanged (it has no existence check, version
  check or audit).
- **Known limitation:** the version check uses the trigger-maintained `updated_at`, so any
  concurrent change to the milestone (including a photo upload) makes the card stale, which
  fails safe: a fresh card is needed.
- **Receipt:** `status` carries `milestone_id`; an executed receipt carries `milestone_id`,
  `deleted_at` and `updated_at` and is checked against the stored card.
- **Tests:** validator, service-boundary, proposal-lifecycle (including the typed
  confirmation flow), scripted-loop, JSON and SSE route, and loop-check suites run in the
  unit project. The conditional update's row-level atomicity needs live integration
  coverage that has **not been run**.

## Reviewed admin actions

These Tier 3 admin actions share one path (`actions/`, `services/action-proposal.service.js`)
and one request field, `selected_action: { tool, ...record IDs }`.

| Tool | Target | What approval does |
|---|---|---|
| `update_task_details` | container, task | Changes only the reviewed title, description or due date |
| `create_milestone` / `update_milestone` | none / milestone | Adds or edits a milestone. Photos stay in the app |
| `restore_container` | deleted container | Restores it |
| `create_public_link` | container | Creates or replaces the public link, returned once to the approver |
| `add_participants_from_group` | container, group | Adds exactly the listed active members (at most 50) |
| `announce_to_workspace` | none | Sends the exact reviewed text. Daily limit per workspace |
| `remind_members` | container | Reminds members with an unpaid target. Once a day per member and container, at most 50, with a daily limit per workspace |
| `remove_group_member` | group, member | Removes one person from one group |
| `convert_to_recurring` | event | Creates one recurring pool from the event; a second is refused |

The target is read when the card is made and again on approval. If anything on
the card differs, the approval is refused as stale and nothing is written.
`create_milestone` and `announce_to_workspace` have no target and are always
offered to admins; the others are offered only once a target is selected.

To add one: write a descriptor in `actions/` (arguments, target IDs, a pure
`plan`, a prompt line), a service in `services/reviewed/` with `load` and
`apply`, a target entry if it has one, and a card builder in the frontend.

## Approve or reject

Send a distinct authenticated POST with an empty JSON body `{}` to:

```text
POST /v1/workspaces/:workspaceId/agent/proposals/:proposalId/approve
POST /v1/workspaces/:workspaceId/agent/proposals/:proposalId/reject
```

Both routes use the per-user `agentActionLimiter` and never call the
model. They reject parameter, identity, tier and tool overrides. Tier 2/3
approval uses the saved parameters, rereads membership, audits the approval,
verifies the bound state and calls the matching existing domain service.
Tier 4 approval returns a token and requires the separate confirmation step
described above. For one
notification, changes to the reviewed title/type/date/read state invalidate
the proposal and the conditional update cannot rewrite an existing read
timestamp. For mark-all,
every saved ID must still exist, belong to the same recipient/workspace and be
unread before execution. The update filters on only those IDs and then verifies
that every target is read. A target concurrently read elsewhere is already in
the desired final state; a later notification is never included.

Tier 2/3 approval returns `{ data: { proposal_id, status: "executed", result } }`.
The single-notification result contains `notification_id`, `is_read: true` and
the database's stored `read_at`. The mark-all result contains the bound
`notification_count` and the actual `updated_count`; the latter can be smaller
when another request read a bound notification during execution. For
`update_my_profile`, the result contains the exact approved `changes` and the
stored `updated_at` timestamp.
For `delete_contact`, the result contains only `contact_id` and `deleted: true`.
Rejection returns `{ data: { proposal_id, status: "rejected" } }`.
Repeated successful decisions return the saved receipt; an opposite decision
returns a conflict. Display the decision beside its proposal. Approval does
not call the model or append a conversation turn. Later conversation turns
refresh saved action receipts as described below; current domain facts still
require fresh reads. Saying “approve” in chat cannot execute it.
Disconnecting after submitting approval does not revoke it; retry the same
proposal ID to learn its outcome rather than creating a replacement action.

## Read status and continue the conversation

Read a saved receipt without making a decision:

```text
GET /v1/workspaces/:workspaceId/agent/proposals/:proposalId
```

The route requires authentication, fresh active membership and the same
user/member/workspace/role scope as the proposal. It uses the per-user
`agentActionLimiter` (60 requests per minute, shared with approve, reject and
confirm, separate from chat) and returns `Cache-Control: no-store`. It never calls the
model, writes audit events, renews expiry, repairs an audit or executes an
action. A successful response uses the existing envelope:

```json
{
  "data": {
    "proposal_id": "<proposal-uuid>",
    "tool": "mark_notification_read",
    "notification_id": "<notification-uuid>",
    "status": "executed",
    "expires_at": "<approval-expiry-ISO-timestamp>",
    "checked_at": "<server-check-ISO-timestamp>",
    "result": {
      "notification_id": "<notification-uuid>",
      "is_read": true,
      "read_at": "<stored-database-ISO-timestamp>"
    }
  }
}
```

For `mark_all_notifications_read`, the status response uses
`notification_count` instead of `notification_id`, and an executed result is
`{ "notification_count": 2, "updated_count": 2 }`.

For `update_my_profile`, the status response uses `profile_fields` (the names
of the fields in the proposal) instead of a notification target. An executed
result contains the exact approved values and the stored timestamp, for example:

```json
{
  "changes": { "timezone": "Africa/Lagos" },
  "updated_at": "<stored-profile-timestamp>"
}
```

For `delete_contact`, the status response uses `contact_id` as its target.
An executed result is `{ "contact_id": "<owned-contact-uuid>", "deleted": true }`.

| Status | Meaning |
| --- | --- |
| `pending` | Awaiting approval or rejection. |
| `expired` | The approval deadline passed before execution was claimed. |
| `approval_pending` | Approval processing has started; no saved execution result. |
| `awaiting_confirmation` | The Tier 4 card was approved; a separate typed confirmation is still required. No write occurred. |
| `confirmation_pending` | Typed confirmation is processing, with auditing/revalidation unfinished. No execution was claimed. |
| `indeterminate` | Execution was claimed; the outcome is unconfirmed, possibly still processing. Never assume success/failure or repeat the action. |
| `rejection_pending` | Rejection processing has started; final auditing/storage is incomplete. |
| `rejected` | Rejected without execution. |
| `failed` | The proposal became stale or its conditional update was refused. |
| `audit_pending` | The mutation result was saved but final auditing/completion is unfinished. Repeating approval can finish this without repeating the write. |
| `executed` | The result and final audit are saved. |

Only `audit_pending` and `executed` include `result`. Expiry does not erase a
recorded outcome. Missing, preparing or differently scoped records return
404; corrupt or unavailable storage returns 503. This endpoint reports a
past action; it does not reread the affected notification, profile or contact.

When a conversation resumes, server code finds proposal cards only in validated,
correlated calls/results for the supported proposal tools in retained history.
It ignores IDs in user/assistant prose, other tool payloads and old receipt
arrays. The server rechecks membership and compares each complete historical
card with its scoped Redis record, then adds fresh `action_receipts` to this
turn's initial `get_my_context` result, inside the untrusted-data envelope.
This does not offer another model-callable tool or restore notification or
contact selection.

Refresh is bounded to twelve unique cards; follow-ups start with at most
twelve previous turns. Whole-turn eviction also bounds how long a proposal can
be refreshed. Receipts alone never carry a reference forward after its original
proposal exchange leaves history. A stateless request or new conversation has
an empty receipt array and does not discover proposals from other conversations.

For a missing, changed or unreadable record, internal conversation context gets
only `{ proposal_id, status: "unavailable", checked_at }`, with no historical
target/result substituted. Membership failures stop the turn before the model
is invoked. Prompts require action claims to use this turn's fresh receipts,
never old cards/receipts or user claims of approval. JSON and SSE follow-ups use
the same refresh path; neither can execute a write.

## Expiry, failures and audit

Pending approval expires fifteen minutes after issuance. Redis retains records
and receipts for seven days from issuance, so cards in saved conversations can
still show their outcome, bound to the exact user, membership,
workspace and role. Commands have a one-second deadline. Missing/differently
scoped IDs return `AGENT_PROPOSAL_NOT_FOUND` (404); expired approvals return
`AGENT_PROPOSAL_EXPIRED` (410). Corrupt/unavailable storage returns
`AGENT_PROPOSAL_UNAVAILABLE` (503). There is no memory fallback or rebuilding
of a missing proposal from client data.

Atomic comparisons serialize decisions. `AGENT_PROPOSAL_BUSY` (409) means
another transition won; retry the same decision to check its outcome.
`AGENT_PROPOSAL_STALE` (409) means the reviewed notification/contact state or
profile fields changed and need a new proposal. Proposals for a selected
notification or contact also need a fresh selection. A conditional database
conflict applies no write.
`AGENT_PROPOSAL_INDETERMINATE` (409) means the result is unknown: check the
affected notification, profile or contact before starting another action.
Execution claims are never reclaimed to repeat mutations after a crash or lost
acknowledgement.

Proposal, approval, execution and rejection events use `audit.log` and the
new `AUDIT_ACTIONS` entries. Tier 4 adds a dedicated secondary-confirmation
event before execution and retains the actual conversation/session trace.
Metadata identifies the proposal, turn, tool,
tier, exact parameters and agent origin. `audit.fromReq` supplies HTTP actor
metadata; identity stays pinned to authenticated context. Notification text,
contact values and contact labels are excluded from audit metadata. Stable
audit UUIDs use insert-only conflict handling, preserving the append-only
table without duplicating retry events.

Required auditing fails closed before execution. If a successful result was
saved but final auditing failed, repeating approval completes the audit and
returns the receipt without rerunning the write. Failure audit metadata
distinguishes unknown execution outcomes. If result storage fails, execution
auditing is still attempted and the API reports uncertainty. Redis and
Postgres do not share a transaction: a crash or outage can leave an unresolved
claim or missing completion audit. The mark-all service performs a bounded
exact-set update and final-state read; an outage after any mutation stays
indeterminate and the proposal executor never repeats it. Broader writes need
their own durable guarantees.

Existing notification, profile and contact HTTP calls and ordinary audit
callers retain their default behavior. New service options are internal and cannot be set
through model or approval input. No schema changes are required.

Unit tests cover scoped handlers, exact-set mark-all behavior, real HTTP
composition with mocked services, Redis scripts, races, stale snapshots,
conditional profile updates and contact deletion, audit recovery, uncertain
writes, read-only status and fresh conversation receipts. Receipt tests also cover
stale membership, corrupt/missing records, hostile history and cancellation.
`tests/integration/database/notification-proposals.test.js` covers real
membership joins, conditional updates and append-only audit deduplication;
it requires the Postgres/PostgREST/Redis test stack and has not been run here.
Profile field comparisons, soft-deleted user filtering and concurrent updates
still need verification against that real stack; unit mocks do not prove
database atomicity.
Contact deletion tests cover ownership, complete snapshot comparisons, model
target overrides and JSON/SSE receipts without restored selection. Real
database/PostgREST coverage of the conditional contact delete remains pending.
Live-model proposal behavior and deployed Redis recovery remain evaluation
and integration work.
