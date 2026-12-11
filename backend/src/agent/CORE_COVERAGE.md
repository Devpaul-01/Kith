# Core backend agent coverage checklist

Baseline established on **2026-11-18**, including the existing uncommitted
resolve-dispute implementation. This tracks actual reachable scope, not the
presence of an underlying service. Each subsequent approved slice updates it.
Frontend work, uploads, Tier 5 and lower-priority expansion remain excluded.

## Verification status

- Hardened resolution + ordinary dispute service targeted units:
  **5 suites / 470 tests passed** with the CLI timeout override.
- Initial full unit baseline: **130 suites passed / 1 failed; 5,600 tests passed /
  3 failed**, all failures were 5-second timeouts in `dispute-raise-route.test.js`.
- Post-hardening full unit regression: **132 suites / 5,617 tests passed**
  (including the new viewed-container suite), with no timeout override.
- Dispute integration suites (`dispute-proposals`, `dispute-resolution-atomic`,
  `dispute-raise-atomic`, `dispute.routes`): **4 suites / 66 tests passed** on a local Postgres 16 +
  PostgREST v12.0.2 + Redis stack with `migrations/001_schema.sql` applied. This
  is not a CI run. The remaining integration/rate-limit suites were not run.
- Real-model behavior, target database ranked-search definitions/indexes/ACLs
  and deployment correctness: **unverified**. No production data or paid calls.
- The [approved resolution SQL patch](DISPUTE_EXECUTION_SCHEMA_PROPOSAL.md)
  is implemented in `migrations/001_schema.sql` and the reviewed service branch.
  It has **not been deployed** to an existing database. The real
  `dispute-resolution-atomic.test.js` race/rollback/ACL suite passed locally;
  its ACL fixtures use test-created roles, not target Supabase roles.

Verification commands from `backend/` (Jest 29 uses the singular flag):

```sh
npm run test:unit -- --runInBand --testPathPattern=dispute-resolve
npm run test:unit -- --runInBand --testTimeout=30000
# Only on the isolated real test stack; not run in this sandbox:
npm run test:integration -- --testPathPattern=dispute-proposals
```

ESLint is installed but no project configuration was found; normal lint cannot
run as configured. The added suite **passed** explicit `no-undef` /
`no-unused-vars` checks with Node/Jest/ES2022 environments, plus `node --check`
and `git diff --check`. These checks do not execute the integration cases.

## Reachable core writes (preserve these scopes)

| Tool | Tier | Current supported scope | Remaining core extension |
| --- | --- | --- | --- |
| `update_my_profile` | 2 | Caller account profile | No auth expansion |
| `update_task` | 2 | Own active unconfirmed task progress/completion note | Admin transitions stay separate |
| `create_ledger_entry` | 2 | Own base-currency non-crypto contribution to an event, or to a selected open cycle of a recurring container; pending even for admin | Separate Tier 4 on-behalf/proxy; expense permission/tier checkpoint |
| `confirm_ledger_entry` | 3 | Pending or proof-uploaded base-currency contribution (path-free proof projection, digest-bound) in an event or an open recurring cycle, active non-proxy participant | Expenses/corrections, foreign currency/crypto, proxies; atomic proof/cycle protection needs an RPC decision |
| `create_container` | 3 | Event metadata/date/tracking flags; recurring pool with explicit cadence/start/end and optional base-currency budget (carry-forward fixed off, start today or later) | Participants/targets/overrides in later tools |
| `create_member` | 3 | Unlinked ordinary member or proxy managed by requesting admin; fixed member role | Supported non-auth metadata only |
| `add_participants` | 3 | One active non-proxy member in an active event | Targets via `set_target` (Step 5) |
| `add_participants_batch` | 3 | Exact set of 1-10 selected members (proxies allowed) in an active event or recurring container; per-member flags, role label, notes | Initial targets via `set_target` (Step 5) |
| `set_target` | 4 | Base target of one money-enabled participant in an active event or recurring container; workspace base currency only; optional due date | Foreign currency, existing per-cycle targets, clearing a target, cycle overrides (`override_cycle`) |
| `override_cycle` | 4 | One upcoming/open cycle of an active recurring pool: `pause_pool` (cycle skipped, targets kept; no paid entries), `skip_member` (member's cycle target removed; member not paid) or `adjust_target` (member's cycle target replaced in base currency, same due date); required reason | Foreign currency, creating cycle targets, base targets (`set_target`), reopening a paused cycle, target-history and cycle-target reads |
| `create_task` | 3 | Assigned/unassigned task in active task-enabled event/recurring container | Reassignment and batches are separate tools; non-proxy assignees only |
| `delete_container` | 4 | One container soft-deleted (`deleted_at` set at execution, status unchanged) and refused when any ledger entry is confirmed/resolved (re-checked at execution); no model arguments; real participant/task/entry counts on the card, everything preserved and restorable, no notification; one conditional update, required `container.deleted` audit | Hard delete, force, cascades, notifications, closing the check/write race in the database, the ordinary route (unchanged) |
| `remove_participant` | 4 | One participant row removed from one container (any status) and refused when they have any confirmed/resolved ledger entry in it (re-checked at execution); no model arguments; card shows real unsettled-entry/open-task counts preserved and the target-history and carry-forward counts that are **permanently deleted with the participant** (database cascade); member stays in the workspace, no notification; one conditional delete, required `container.participant_removed` audit | Changing flags/role, deleting the member, force, keeping history, notifications |
| `delete_member` | 4 | One workspace member soft-deleted with the ordinary route's semantics (`deleted_at` set at execution, `is_active` false); no model arguments, no force or hard delete; last active admin protected and the acting admin cannot remove themselves (both re-checked at execution); card shows real participation/task/entry/proxy counts as preserved; best-effort `member_removed` notification and membership-cache invalidation after the certified change (receipt says `invalidation_requested`); one conditional update, required `member.removed` audit | Force/hard delete, role or detail changes, self-removal, notification control |
| `delete_task` | 4 | One task soft-deleted with the ordinary route's semantics (`deleted_at` set at execution; proofs, files, status and completion untouched, nothing hard-deleted, nobody notified); no model arguments, no force/hard delete/file option; card shows the real stored attachment count and says files stay in storage; whole context re-read and compared at execution; one conditional update; new required `task.deleted` audit | Force/hard delete, file removal, restore, status or assignee changes |
| `delete_milestone` | 4 | One milestone soft-deleted with the ordinary route's semantics (`deleted_at` set at execution; photos, files and containers untouched, nothing hard-deleted, nobody notified); no model arguments, no force/hard delete/photo option; selection via the existing milestone detail read; card shows title/date/type and says photos are left in place (no photo count: the existing read has none); whole context re-read and compared at execution; one conditional update; new required `milestone.deleted` audit | Creating/editing milestones, timeline work, force/hard delete, photo removal, restore |
| `complete_container` | 4 | One active container with no completion data marked `completed` (time set at execution) with optional outcome details (no files); real participant/open-task/unsettled-entry counts on the card, tasks/entries/participants untouched; one conditional update, required `container.completed` audit, then best-effort `"<name> completed"` milestone (fixed ID) and participant notification, reported honestly in the receipt | Outcome files/uploads, archiving, deleting, closing or resolving tasks/entries, the ordinary route (unchanged) |
| `override_task_status` | 4 | One task of an active task-enabled container moved to `pending`/`in_progress`/`completed`/`cancelled` (not `overdue`); completion time/completer set at execution or cleared, admin confirmation always cleared, proofs untouched and never verified; optional note; one conditional update, required `task.status_overridden` audit | Note-only changes, same-status requests, notifications, proof verification, the ordinary override route (unchanged) |
| `bulk_create_tasks` | 3 | Explicit list of new tasks (validator max 50; card must fit the 16 KiB record, ~10 short tasks) in one active task-enabled event/recurring container; selected non-proxy task-enabled participants; one atomic multi-row insert with fixed IDs, one `task.bulk_created` audit | Partial-success mode, proxies, status/sort overrides, splitting; practical size bound needs a shared record-limit decision |
| `admin_confirm_task` | 3 | Completed unconfirmed task, exact existing attachment metadata | Transactional hardening, never upload finalization |
| `record_contribution_for_member` | 4 | Admin records a base-currency contribution for another member of an active event container; confirmed immediately (stated on the card); proxy only by its manager with a proxy action record; typed confirmation; stable key | Recurring/cycle on-behalf, expenses, foreign currency; proxy scope relaxation to any admin; RPC for atomic entry+proxy audit |
| `create_invite` | 3 | Admin creates a 7-day invite; link delivered once in the approval response only; ID-idempotent; native audit | A lost response cannot be recovered (revoke and recreate) |
| `revoke_invite` | 4 | Admin removes one unused invite; token never selected or shown; conditional delete requiring unused; typed confirmation | Used invites; no native audit event |
| `delete_group` | 4 | Admin deletes one group and its memberships; membership count at review; `updated_at`-guarded delete; typed confirmation | Member-add race inside the delete window; RPC decision |
| `create_group` | 3 | Admin creates a group with an exact valid member set (may be empty); proposal-ID idempotent; all-or-nothing on definite member failure | Not one DB transaction; member removal race; RPC decision |
| `update_group` | 3 | Admin renames/re-describes one group; `updated_at` version guard | — |
| `add_group_members` | 3 | Admin adds an exact valid member set; invalid rejected; already-members reported | Member removal race; RPC decision |
| `delete_proof` | 4 | Owner (unconfirmed) / admin (also confirmed) removal of one exact attached proof record; conditional UPDATE bound to exact proofs; file and status unchanged | Disputed/resolved entries (stricter than service), file deletion, upload/finalization; live-DB proof of the proofs predicate |
| `delete_ledger_entry` | 4 | Owner/admin hard delete of a pending/proof-uploaded base-currency contribution and its proof records; conditional DELETE; typed confirmation; files kept in storage | Confirmed/disputed/resolved entries, expenses; storage cleanup; live-DB proof of the proofs predicate |
| `add_correction` | 4 | Additional positive confirmed correction linked to a confirmed base-currency event contribution; typed confirmation; stable key; unchanged original | Recurring/cycle sources, corrections of corrections, negative/reversal, proxies; atomic source lock needs an RPC decision |
| `raise_dispute` | 4 | Own confirmed positive base-currency event contribution | Reviewed transaction; recurring and approved on-behalf/proxy cases |
| `resolve_dispute` | 4 | Admin closes selected owner-raised dispute; transaction locks eligibility and requires exact dual transitions | Broaden approved cases only later; real-stack/deployment verification |

All existing tools retain independent permission checks, structured current-
request selection and separate approval. Both dispute actions require the
private token-bound typed confirmation endpoint. Names, historical IDs and
spoken/chat “confirm” do not grant selection or approval.

## Missing core tools (not exposed as completed)

- [x] Tier 2: `add_dispute_note` (atomic append shared with the HTTP route).
- [x] Chat-only target selection: `select_target` resolves a described record on
  the server (auto-bind for a clear Tier 2/3 match, picker otherwise, Tier 4
  always a picker). The frontend renderer for `selection_request` is not built.
- [x] Target resolution for compound targets (`create_task`, `add_participants`).
- [ ] Target resolution for notifications (kept as explicit client selection).
- [x] Tier 3 `archive_container` (reviewed compare-and-set, no schema change).
- [x] Tier 3 `update_container` (reviewed compare-and-set, no schema change; tracking is enable-only, base-currency budgets only).
- [x] Tier 3 `update_member` (metadata only; reviewed compare-and-set; `member.updated` audit plus profile history rows).
- [x] Tier 3 `add_participants_batch` (exact multi-member sets, recurring, proxies, role labels/notes; no targets).
- [x] Tier 3 `update_participant` (flags, role label, notes; reviewed value-based compare-and-set; `container.participant_updated` audit; no schema change).
- [x] Tier 3 `reassign_task` (reviewed compare-and-set, no schema change; active proxy participants with tasks enabled are valid assignees).
- [x] Tier 3 `bulk_create_tasks` (opt-in atomic reviewed batch; single multi-row insert with fixed IDs; oversized cards rejected before mutation; no schema change).
- [x] Tier 3 groups: `create_group`, `update_group`, `add_group_members`.
- [x] Tier 3 invitations: `create_invite` (one-time response hook in the orchestrator).
- [x] Tier 4 ledger: on-behalf/proxy contributions (`record_contribution_for_member`).
- [x] Dispute broadening to recurring-cycle entries (approved schema patch applied).
- [ ] Dispute broadening to proxy-owned entries: needs a product rule for the disputing party; excluded.
- [x] Tier 4 `set_target` (base-currency base target via `set_contributor_target_atomic`; certified previous/new rows; `container.target_set` audit; no schema change; never claims existing cycle targets changed).
- [x] Tier 4 `override_cycle` (pause/skip/adjust on an existing cycle via the new `apply_cycle_override_atomic` RPC ([patch](OVERRIDE_CYCLE_SCHEMA_PROPOSAL.md), approved, **not deployed**); certified override/cycle/target rows; `cycle.override_applied` audit; RPC integration suite written but not run).
- [x] Tier 4 `override_task_status` (reviewed transition with cleared stale completion/confirmation fields; single conditional update; `task.status_overridden` audit; no schema change).
- [x] Tier 4 `complete_container` (reviewed completion with server-counted effects; single conditional update; `container.completed` audit; best-effort milestone and notification with an honest receipt; no files; no schema change).
- [x] Tier 4 `delete_container` (reviewed soft delete with paid-entry restriction re-checked at execution; single conditional update; `container.deleted` audit; everything preserved; no schema change; check/write race documented).
- [x] Tier 4 `remove_participant` (reviewed removal with paid-entry restriction re-checked at execution; cascade of target history and carry-forwards shown on the card; single conditional delete; new `container.participant_removed` audit; no schema change; check/delete race documented).
- [x] Tier 4 `delete_task` (reviewed ordinary soft delete, no force/hard delete or file removal; real attachment count on the card; single conditional update; new required `task.deleted` audit; no notification; no schema change).
- [x] Tier 4 `delete_member` (reviewed ordinary soft delete, no force/hard delete; last-active-admin protection and no self-removal re-checked at execution; single conditional update; existing `member.removed` audit made required; best-effort notification and cache invalidation; no schema change; check/write race documented).
- [x] Tier 4 `delete_milestone` (reviewed ordinary soft delete, no force/hard delete or photo removal; existing milestone detail read for selection; single conditional update; new required `milestone.deleted` audit; no notification; no schema change).
- [ ] Tier 4 lifecycle: `revoke_invite`, `delete_group` (not part of this agent's scope).

## Remaining platform slices

- [x] Reviewed resolution transactional checks and required dual transitions
  implemented; ordinary resolver lock order coordinated. Local real-stack
  integration passed; CI and target deployment remain pending.
- [ ] Other money/target/destructive transactional checks beyond disputes.
  Include ordinary HTTP/job writers in lock/race tests.
- [x] Reviewed dispute **raise** transactional hardening implemented in the
  schema and service ([patch](DISPUTE_RAISE_SCHEMA_PROPOSAL.md)); local real-stack
  integration passed. CI and target deployment remain pending.
- [x] Separate read-only `viewed_container_id` context; never action selection.
- [ ] Service-calculated monthly summaries after date/timezone/status semantics
  are settled; no model arithmetic.
- [ ] Groq STT/TTS after availability, audio limits, privacy and modality contract
  review. No provider migration or new dependency without discussion.
- [ ] Deterministic loop/proposal fixtures, real-service CI coverage, redacted
  traces and opt-in paid Groq evaluations after spend authorization.
- [x] Configuration-level provider factory with ordered fallback (Gemini, Mistral, Groq).

**Explicit later gates:** foreign-currency/crypto writes, expense authorization
and tier, proxy manager vs any-admin scope, broadened disputable statuses,
transactional/schema patches and durable execution markers. Corrections remain
additional positive confirmed linked entries, not replacements or reversals.

**Intentionally excluded:** agent upload-finalizers `confirm_proof` /
`confirm_task_proof`, all Tier 5, frontend implementation. Existing lower-priority
handlers stay intact; no new housekeeping/contact/timeline/milestone creation
or update work is part of this milestone.
