# Dispute broadening to recurring-cycle entries: schema/RPC patch

Status: **approved and applied (recurring-cycle entries only).** Paul approved the
recommended scope by instructing Step 6 to start. The patch is now in
`migrations/001_schema.sql` (both reviewed RPCs, marked "Step 6"); the original
proposal SQL remains in `DISPUTE_RECURRING_RPC_PATCH.sql` for reference. Proxy-owned
entries are **not** covered and remain excluded (see the open question below).
The Node side shipped in the same change; database-level coverage is in
`tests/integration/database/dispute-recurring-atomic.test.js`.

## What the RPCs enforce today

Both `raise_dispute_reviewed_atomic` and `resolve_dispute_reviewed_atomic` reject
anything but: an `event` container, no cycle (`cycle_id IS NULL`), a non-proxy
owner, a non-crypto base-currency `contribution` that is `confirmed` (raise) or
`disputed` (resolve), with strict snapshot equality against what the service sent.
Because the database re-checks these rules under row locks, the agent cannot
broaden them in application code alone.

## Recommended scope

1. **Recurring-cycle entries: recommended, small, proposed below.** A confirmed
   base-currency contribution in an active, money-enabled **recurring** container
   whose `cycle_id` belongs to that container. Event containers keep requiring no
   cycle. The cycle's own status (open or closed) does not matter for a dispute:
   disputes are about a confirmed money record, and resolving one changes no
   amounts. Resolution still leaves both records `resolved` with no monetary change.
2. **Proxy-owned and on-behalf entries: not proposed; needs a product rule.** An
   entry an admin recorded for a regular member is already disputable by that
   member (the owner is a normal active member). A proxy-owned entry is different:
   `disputes.raised_by` is tied to the entry owner (resolve checks
   `raised_by = owner`), and a proxy member has no login, so a dispute would have to
   be raised by the proxy's manager. That breaks the "raised by the owner"
   invariant and defines a new disputing party. Options for you: (a) leave proxy
   entries out (current behavior, recommended); (b) let the proxy's manager raise,
   which needs the owner lookup and `raised_by` rule changed in both RPCs and a
   snapshot field for the proxy/manager so cards stay truthful.

## The patch (recurring-cycle entries only)

Two hunks per function, nothing else changes (locks, snapshot equality, status
transitions and grants are identical; `CREATE OR REPLACE` keeps the grants):

```diff
--- current raise_dispute_reviewed_atomic
+++ proposed
@@ -43,3 +43,3 @@
        OR v_container.id IS NULL OR v_container.workspace_id <> p_workspace_id
-       OR v_container.container_type <> 'event' OR v_container.status <> 'active'
+       OR v_container.container_type NOT IN ('event', 'recurring') OR v_container.status <> 'active'
        OR NOT v_container.enable_money OR v_container.deleted_at IS NOT NULL
@@ -52,3 +52,9 @@
        OR v_entry.original_amount <> v_entry.base_amount OR v_entry.is_crypto
-       OR v_entry.payment_method = 'crypto' OR v_entry.cycle_id IS NOT NULL
+       OR v_entry.payment_method = 'crypto'
+       -- An event entry has no cycle; a recurring entry belongs to a cycle of THIS container.
+       OR (v_container.container_type = 'event' AND v_entry.cycle_id IS NOT NULL)
+       OR (v_container.container_type = 'recurring'
+           AND (v_entry.cycle_id IS NULL OR NOT EXISTS (
+                SELECT 1 FROM public.container_cycles c
+                WHERE c.id = v_entry.cycle_id AND c.container_id = v_container.id)))
        OR v_entry.corrects_entry_id IS NOT NULL

--- current resolve_dispute_reviewed_atomic
+++ proposed
@@ -57,3 +57,3 @@
        OR v_container.id IS NULL OR v_container.workspace_id <> p_workspace_id
-       OR v_container.container_type <> 'event' OR v_container.status <> 'active'
+       OR v_container.container_type NOT IN ('event', 'recurring') OR v_container.status <> 'active'
        OR NOT v_container.enable_money OR v_container.deleted_at IS NOT NULL
@@ -66,3 +66,9 @@
        OR v_entry.original_amount <> v_entry.base_amount OR v_entry.is_crypto
-       OR v_entry.payment_method = 'crypto' OR v_entry.cycle_id IS NOT NULL
+       OR v_entry.payment_method = 'crypto'
+       -- An event entry has no cycle; a recurring entry belongs to a cycle of THIS container.
+       OR (v_container.container_type = 'event' AND v_entry.cycle_id IS NOT NULL)
+       OR (v_container.container_type = 'recurring'
+           AND (v_entry.cycle_id IS NULL OR NOT EXISTS (
+                SELECT 1 FROM public.container_cycles c
+                WHERE c.id = v_entry.cycle_id AND c.container_id = v_container.id)))
        OR v_entry.corrects_entry_id IS NOT NULL
```

## Node-side changes to ship in the same release

- Dispute context/entry schemas (`dispute-raise` / `dispute-resolve` validators):
  `container_type` becomes `event | recurring`; `cycle_id` becomes nullable uuid
  with the cross-rule (event => null, recurring => non-null). The snapshot already
  carries `cycle_id` and `container_type`, so the SQL comparison needs no new keys.
- `dispute.service` reads: allow `recurring`, and verify the cycle row belongs to
  the container before building the context (mirrors the SQL rule).
- Cards and prompts: show the cycle on the card for recurring entries.
- Update the tests that currently assert event-only and no-cycle behavior, and add
  recurring cases (raise, resolve, stale cycle, foreign cycle, closed cycle).

## Verification still required before it ships

The existing integration tests for these RPCs (`dispute-resolution-atomic`,
`dispute-proposals`) need recurring cases run against a real Postgres with the
patch applied, including a concurrent writer racing the cycle and the entry. They
cannot be run in the environment this proposal was written in.
