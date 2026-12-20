# Events & Recurring Pools: how it works and how to test it by hand

Written from the code on `main` (after commit `b513488`). Nothing here was exercised against a running
Supabase/Redis stack by me: the backend integration suites and Playwright E2E could not run in my sandbox.
Where I am inferring rather than reading code, it says so.

## 1. The two kinds of container

| | **Event** | **Recurring pool** |
|---|---|---|
| Purpose | One-off thing: wedding, funeral, trip | Repeating dues: monthly contribution, weekly savings |
| Dates | one `event_date` | `recurrence_start`, optional `recurrence_end`, a cadence |
| Category | required (celebration / memorial / financial / logistical / other) | **not used** |
| Money | one target per participant, ledger, optional budget | one *standing* target per participant, copied into a target **per cycle** |
| Extra tab | none | **Cycles** (admin only) |
| Can complete / convert | yes | no. Completing and converting are event-only |

Tabs on a container: Overview, Ledger (if money on), Tasks (if tasks on), Participants (admin), Cycles (admin, pools), Summary.
Creating, editing, participants, targets, cycles, completing, archiving and public links are all **admin-only**.

## 2. How a recurring pool works

### 2.1 Creation
Required: name, type = Recurring, cadence, start date. Optional: end date, "Every X days" (custom only), money, tasks,
**Carry forward unpaid amounts**. The server queues cycle generation straight after creating the pool.

### 2.2 Cycles
Generation (`generateCycles`) writes cycles from the start date up to **3 months ahead of today** (or the end date, if sooner),
at most 520 per run.

| Cadence | Cycle runs | Notes |
|---|---|---|
| weekly | 7 days | the "Every X days" box is shown for weekly in the UI but **ignored** by the server |
| monthly | 1 month | keeps the start date's day-of-month; start on the 31st gives 28/29/30-day clamps and back to 31 |
| quarterly / yearly | 3 / 12 months | same anchoring |
| custom | `recurrence_days` days (default 30) | 1 to 366 |

Cycle status:
- `upcoming`: start date is in the future.
- `open`: start date is today or earlier and it has not been closed yet.
- `closed`: ended; set only by the hourly job.
- `skipped`: the whole pool was paused for that cycle.

**A start date in the past creates every elapsed cycle as `open`.** The hourly job then closes the ones that have ended.
Handy for testing (section 5).

### 2.3 Targets
- A participant's **standing target** (Participants tab, "set target") is the amount per cycle. It lives with `cycle_id = NULL`.
- Each cycle gets its own target row per money-enabled participant (`contributor_targets` with that `cycle_id`).
- Targets are never edited. A new one is inserted and the old one is marked not current, so history is kept (target-history endpoint).
- Product decision **D2**: changing the standing target updates **upcoming** cycles only. The open cycle keeps its billed amount.
  To change the open cycle use Cycles, Override, Adjust Target.
- A participant added after cycles exist gets targets for every open/upcoming cycle straight away.
- Money participants only: a participant with money off never gets cycle targets.

### 2.4 Paying
- A contribution made with no cycle chosen goes to the cycle that is `open` **today in the workspace's timezone**. Expenses have no cycle.
- Status of a new entry: a member's own entry is `pending`; an admin recording for someone else is `confirmed` at once;
  an admin recording their **own** payment is `pending` if another admin exists (a sole admin is auto-confirmed).
- An admin confirms or rejects pending entries on the Ledger tab. Only confirmed (or disputed-then-resolved) money counts as paid.
- Per-member cycle status: `pending` (nothing paid), `partial`, `paid`, `overdue` (cycle closed, still short), `skipped` (no target in that cycle).

### 2.5 Closing a cycle and carry-forward
Hourly job (minute :01 UTC) per workspace, using that workspace's local date:
1. opens `upcoming` cycles whose start has arrived and sends each participant a `cycle_started` notification with *their* amount;
2. closes `open` cycles whose end date has passed (oldest first). For each closed cycle:
   - if **Carry forward unpaid** is on, anyone short (`target - confirmed paid`) has that shortfall **added to the next open/upcoming cycle's target**
     (it is a debt on the target, not a ledger entry) and gets a `carry_forward_applied` notification; this happens once per member per cycle;
   - more cycles are generated.
3. If carry-forward is off, the shortfall is simply shown as `overdue` and goes nowhere.

If a member pays late and the admin confirms it, the carried debt is **released once** by a database trigger
(`cycle_carry_forwards.released_amount`), so the next cycle's expected amount drops again. The original carried `amount` is kept.

Other schedules: reminders daily 07:00 UTC (payment due, overdue, and "cycle closes within 3 days with a balance");
cycle-generation maintenance daily 03:00 UTC.

### 2.6 Overrides (Cycles tab, Override button, only on `open` or `upcoming` cycles)
| Override | Effect | Refused when |
|---|---|---|
| **Skip member** | that member has no target in that cycle | the member already has non-reversed entries in the cycle or carried-in debt: **409** |
| **Adjust target** | replaces that member's amount for that cycle (needs member and amount) | amount is not > 0 |
| **Pause pool** | cycle becomes `skipped` for everyone | n/a |

The **latest** override for a member and cycle wins (adjust after skip un-skips). `member_id` must be a participant of this pool.
Not checked by me: what Pause does to a cycle that already has payments. It only flips the status. Worth a look.

### 2.7 Summary tab maths (pools)
- *Expected so far* = sum of current targets of cycles that are `open` or `closed`, minus carried amounts still owed (so debt isn't counted twice).
- *Paid* = confirmed credits against those cycles (upcoming and skipped cycles don't count).
- Progress is capped per member, so one person overpaying can't hide someone else's arrears.
- Non-admins see totals plus only their own row in detail.

## 3. How an event works
- **Complete** (admin): needs `active`. Optional outcome text and up to 10 files (uploaded first; the server checks the path, never trusts a URL).
  Sets `completed`, notifies participants. Completing twice gives **409**. It no longer creates a "completed" milestone (D7).
- Completed events can still be edited (outcome notes/photos) but **cannot take new contributions or expenses** (409, also blocked in the database).
  Admins can still confirm or reject entries that were already submitted.
- **Convert to recurring** (admin): works on `active` or `completed` events; copies participants into a new pool. Only once per event (second try: **409**).
- **Archive**: read-only afterwards (edit gives 422); no unarchive exists yet. The public page for an archived container returns 404.
- **Delete** (soft): refused if confirmed/resolved ledger entries exist. **Restore** brings it back.
- **Public link**: admin generates it, copies it (`/event/<token>`), revokes it (the old link dies; a new link gets a new token).
  The page shows the cover, name, totals and, only if `public_show_names` is on, contributor names. For **new** containers that is **off** by default (D3).
- Participants can't be removed while they have pending, confirmed or disputed entries. Resolve those first.

## 4. Where it runs (read before testing cycles)
- Cycle generation and the hourly job need **Redis + the worker** (`npm run dev` / `node src/start-all.js` with `REDIS_URL` set).
  Without Redis the API starts but no cycles are generated. A new pool will have an empty Cycles tab.
- "Today" is the **workspace timezone**, so a cycle opens at your workspace's midnight, not UTC's.
- There is no button or endpoint to run the job. Options (local/test database only, never production):
  1. wait for minute :01 of the hour;
  2. from `backend/`: `node -e "require('dotenv').config(); require('./src/services/cycle_lifecycle.service').runCycleLifecycle().then(()=>process.exit(0))"`
  3. Bull Board at `/admin/queues` if `BULL_BOARD_USERNAME`/`PASSWORD` are set: add a job to `cycle-lifecycle-queue`.
- To force a cycle to end without waiting, edit the date in your **test** database, e.g.
  `update container_cycles set cycle_end = current_date - 1 where id = '<cycle id>';` then run the job.

## 5. Manual test plan

Set up first: one workspace, you as admin, two or three more members (add one *proxy* member if you have them), workspace currency noted.

**A. Create a pool** (the thing you just hit)
1. Create, Type: Recurring. Category must **not** appear. Pick Monthly, a start date (try the 1st), leave end date empty, money on, Create.
2. Expect: created, no "Choose a category", no "Invalid date". Open it: Cycles tab shows cycles up to about 3 months ahead (needs worker).
3. Repeat with an end date earlier than start: blocked with the end-date message. With a custom cadence and 10 days: cycles are 10 days long.

**B. Participants and targets**
1. Participants, add 3 members with money on. Set standing targets (say 100 / 100 / 50).
2. Cycles: every open/upcoming cycle should show each person's target. Expect no "skipped" for anyone.
3. Change one member's standing target to 150: **upcoming** cycles change, the **open** one does not (D2).
4. Add a 4th participant afterwards: they get targets for existing open/upcoming cycles.

**C. Paying and confirming**
1. As a normal member, record a contribution: status `pending`, attached to today's open cycle.
2. As admin, confirm it. Summary expected/paid/progress updates; member shows `paid` or `partial`.
3. As admin, record a payment for a member: confirmed immediately.
4. Try recording a contribution after you complete/archive an *event*: should be refused with 409.

**D. Overrides**
1. Adjust Target on the open cycle for one member: only that cycle/member changes; Summary expected total changes.
2. Skip Member on an *upcoming* cycle: that member has no target there.
3. Skip Member on the open cycle for someone who has already paid: **409**.
4. Adjust after Skip for the same member/cycle: skip is undone.
5. Pause Pool on an upcoming cycle: it becomes `skipped`, nobody gets a target. Then try overriding it again: refused (only open/upcoming).

**E. Rollover and carry-forward (fastest route)**
1. Create a pool with **Carry forward unpaid ON**, start = about 2 months ago, monthly. Add members with a target of 100.
2. Cycles appear as `open` (including past ones). One member pays 100 in the first cycle (admin confirms); the others pay nothing.
3. Run the lifecycle job (section 4). Expect: ended cycles become `closed`, oldest first; unpaid members get a `carry_forward_applied` notification;
   the *next* cycle's target for them is 100 + what they owed; the member who paid has no carry.
4. Have a short member pay late and admin confirms: their next-cycle expected amount drops back (released once; confirming twice must not release twice).
5. Repeat with carry-forward OFF: cycles close, members show `overdue`, no target increase.
6. Run the job twice in a row: second run must change nothing (idempotent).

**F. Event path**
1. Create an Event (category required here, date required). Add participants, set targets, record and confirm money.
2. Complete with notes (and a file). Try Complete again: 409. Try adding money: refused. Confirm an already-pending entry: works.
3. Timeline lists it **once** (no extra "completed" milestone).
4. Convert to recurring (cadence + start date): new pool with the same participants. Second conversion: 409.
5. Generate public link, open `/event/<token>` in a private window (no login): totals shown, names only if "show names" is on. Revoke: link 404s.
6. Archive: edit blocked, public page 404.

**G. Permissions**
As a non-admin, you should not see Participants/Cycles tabs and any admin API (`/participants`, `/cycles`, create, complete, archive) should return 403.

## 6. Things that are known gaps, not bugs you found
- Members cannot see their own cycle targets or history. Participant routes are admin-only (EP-04, decision D6, deliberately left alone).
- No **unarchive**; completed containers stay editable (D4).
- Far-past start dates are accepted. The cap is 520 cycles per run and the job continues next run (D5). Opening/closing then sends many notifications.
- Soft-deleting a container with pending entries leaves them unconfirmable until it is restored (SE-5).
- Public-page image visibility depends on your storage bucket settings (SE-2); a full CSP is not in place (SE-4).
- Everything in sections 2.5, 4 and 5E depends on Redis/worker timing that I could not observe. If something doesn't happen, check the worker logs first.
