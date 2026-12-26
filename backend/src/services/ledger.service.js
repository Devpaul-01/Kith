// src/services/ledger.service.js
//
// Preserves the idempotency-key flow, the fail-loud idempotency lookup,
// the duplicate-detection window, the correction-restricted-to-confirmed-
// entries rule, and file verification exactly as designed.

const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError, BusinessRuleError, ConflictError, ForbiddenError } = require('../utils/errors');
const { generateUploadUrl, generateDownloadUrl, verifyUploadedFile, assertUploadPath } = require('./storage.service');
const notification = require('./notification.service');
const audit        = require('./audit.service');
const auditSubject = require('./audit-subject');
const { exportLedgerCSV } = require('./export.service');
const logger = require('../utils/logger');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { getSort } = require('../utils/sorting');
const { PAID_STATUSES, PENDING_STATUSES } = require('../constants/ledger-status');
const { sumCredits, sumSpend } = require('../utils/ledger-math');
const { sumMoney, subtractMoney } = require('../utils/money');
const { getBaseCurrency, assertWorkspaceCurrency } = require('../utils/workspace-currency');
const { todayInZone } = require('../utils/workspace-time');

// Defaults to enabled now that the schema confirms the idempotency_key
// column + unique constraint already exist in production.
const IDEMPOTENCY_ENABLED = process.env.IDEMPOTENCY_ENABLED !== 'false';
if (!IDEMPOTENCY_ENABLED) {
  logger.warn('Ledger idempotency-key checking is explicitly DISABLED via IDEMPOTENCY_ENABLED=false.');
}

async function listEntries({ workspaceId, containerId, isAdmin, callerId, query, perPage, offset }) {
  let dbQuery = supabaseAdmin
    .from('ledger_entries')
    .select(`
      *, 
      contributor:workspace_members!contributor_id(display_name),
      recorded_by_member:workspace_members!recorded_by(display_name),
      confirmed_by_member:workspace_members!confirmed_by(display_name)
    `, { count: 'exact' })
    .eq('workspace_id', workspaceId)
    .eq('container_id', containerId);

  if (!isAdmin) {
    dbQuery = dbQuery.eq('contributor_id', callerId);
  } else {
    const contributorFilter = query.contributor_id || query['filter[contributor_id]'];
    if (contributorFilter) dbQuery = dbQuery.eq('contributor_id', contributorFilter);
  }

  const statusFilter = query.status || query['filter[status]'];
  if (statusFilter) dbQuery = dbQuery.eq('status', statusFilter);

  const fromDate = query.from;
  const toDate   = query.to;
  if (fromDate) dbQuery = dbQuery.gte('recorded_at', fromDate);
  if (toDate)   dbQuery = dbQuery.lte('recorded_at', toDate);

  const { field: safeSort, ascending } = getSort(query, {
    allowed: ['recorded_at', 'base_amount', 'status', 'original_amount'],
    defaultField: 'recorded_at',
    defaultDescending: true,
  });

  dbQuery = dbQuery.order(safeSort, { ascending }).range(offset, offset + perPage - 1);

  const { data, error, count } = await dbQuery;
  if (error) throw new Error(error.message);

  const entries = (data || []).map((le) => ({
    ...le,
    contributor_name:   le.contributor?.display_name,
    recorded_by_name:   le.recorded_by_member?.display_name,
    confirmed_by_name:  le.confirmed_by_member?.display_name,
    contributor:         undefined,
    recorded_by_member:  undefined,
    confirmed_by_member: undefined,
  }));

  return { entries, count: count || 0 };
}

async function getEntry({ containerId, entryId, isAdmin, callerId }) {
  const { data: entry, error } = await supabaseAdmin
    .from('ledger_entries')
    .select(`
      *,
      contributor:workspace_members!contributor_id(display_name),
      recorded_by_member:workspace_members!recorded_by(display_name),
      confirmed_by_member:workspace_members!confirmed_by(display_name)
    `)
    .eq('id', entryId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!entry) throw new NotFoundError('Ledger entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  return {
    ...entry,
    contributor_name:   entry.contributor?.display_name,
    recorded_by_name:   entry.recorded_by_member?.display_name,
    confirmed_by_name:  entry.confirmed_by_member?.display_name,
    contributor:         undefined,
    recorded_by_member:  undefined,
    confirmed_by_member: undefined,
  };
}

// Validates that `contributorId` is a money-enabled participant in this
// container, and that a non-admin caller isn't recording/reassigning an
// entry to a proxy member. Returns the participant row (so callers that
// also need participant.money_enabled etc. don't have to re-fetch it).
//
// Factored out of createEntry so updateEntry can run the identical check
// when an admin reassigns contributor_id on a pending entry — previously
// updateEntry only validated contributor_id as a well-formed UUID (via
// Zod), so an admin could reassign a pending entry to someone who wasn't
// even a participant in the container, had money tracking disabled, or
// was a proxy member (bypassing the proxy-admin-only rule that createEntry
// enforces up front).
// EP-11: new money may only be recorded on a live, active container that has money
// tracking on. (migrations/001_schema.sql enforces the same rule in the database for the race
// where the container closes between this check and the insert.) Settling money that
// already exists — confirm, reject, corrections, disputes — is not blocked by this.
function assertContainerOpenForMoney(container) {
  if (!container) throw new NotFoundError('Container not found');
  if (container.deleted_at) throw new ConflictError('This container has been deleted and cannot take new entries');
  if (container.status !== 'active') {
    throw new ConflictError(`This container is ${container.status}; new contributions and expenses can no longer be recorded`);
  }
  if (!container.enable_money) throw new BusinessRuleError('Money tracking is not enabled for this container');
}

// Postgres raises KT409 (migrations/001_schema.sql) when the container closed mid-request. The
// checked-insert RPC re-raises every error as a plain P0001 with the original message
// embedded, so match on the message too.
function rethrowContainerClosed(error) {
  if (error?.code === 'KT409' || /is not open for new money entries/.test(error?.message || '')) {
    throw new ConflictError('This container was just closed and can no longer take new entries');
  }
}

async function validateContributorForContainer({ workspaceId, containerId, contributorId, isAdmin, requireOpenContainer = false }) {
  if (!contributorId) {
    throw new BusinessRuleError('Contributor ID is required');
  }

  // The container's state comes back embedded in the same query (no extra round trip).
  const { data: participant, error: pErr } = await supabaseAdmin
    .from('container_participants')
    .select('*, workspace_member_id, containers!container_participants_container_id_fkey(status, deleted_at, enable_money)')
    .eq('container_id', containerId)
    .eq('workspace_member_id', contributorId)
    .maybeSingle();

  if (pErr) throw new Error(pErr.message);
  if (!participant) throw new BusinessRuleError('Contributor is not a participant in this container');

  if (requireOpenContainer) assertContainerOpenForMoney(participant.containers);

  const { data: member, error: mErr } = await supabaseAdmin
    .from('workspace_members')
    .select('is_proxy')
    .eq('id', participant.workspace_member_id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (mErr) throw new Error(mErr.message);

  if (member?.is_proxy && !isAdmin) {
    throw new ForbiddenError('Only admins can record contributions for proxy members');
  }

  if (!participant.money_enabled) {
    throw new BusinessRuleError(
      'Money tracking is not enabled for this participant. ' +
      'Enable it from the Participants tab before recording a ledger entry.'
    );
  }

  return { participant, isProxy: !!member?.is_proxy };
}

async function getContainerName(containerId) {
  const { data } = await supabaseAdmin.from('containers').select('name').eq('id', containerId).maybeSingle();
  return data?.name || 'this pool';
}

// What an audit entry for a ledger action should say it was about: the pool, the
// member who paid and the amount, captured now so the entry still reads correctly
// after a rename or delete (ACT-06). Names are best effort (see audit-subject.js).
async function ledgerAuditMetadata({ containerId, contributorId, amount, currency }) {
  const [container_name, contributor_name] = await Promise.all([
    auditSubject.containerName(containerId),
    auditSubject.memberName(contributorId),
  ]);
  return { container_name, contributor_name, amount: amount != null ? `${amount} ${currency || ''}`.trim() : null };
}

async function countActiveAdmins(workspaceId) {
  const { count, error } = await supabaseAdmin
    .from('workspace_members').select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true);
  if (error) throw new Error(error.message);
  return count || 0;
}

// idempotency_key is UNIQUE across the whole table. A key chosen by one client
// must not collide with another workspace's (that used to surface as a 500 when
// the insert lost on 23505 but the replay lookup, scoped to the workspace,
// found nothing) nor let one member replay-read another's entry, so the stored
// key is namespaced by workspace and caller.
function scopedIdempotencyKey(workspaceId, callerId, key) {
  return `${workspaceId}:${callerId}:${key}`;
}

// Same key + a different request is a client bug (a reused key), not a replay.
function assertSameRequest(existing, data, contributorId) {
  const same = Number(existing.original_amount) === Number(data.original_amount)
    && existing.entry_type === data.entry_type
    && (contributorId === undefined || existing.contributor_id === contributorId);
  if (!same) {
    throw new BusinessRuleError('This idempotency key was already used for a different payment. Use a new key for a new payment.');
  }
}

async function createEntry({ workspaceId, containerId, data: rawData, isAdmin, callerId, force, idempotencyKey: rawIdempotencyKey, actorDisplayName, actorCtx, baseCurrency, timezone }) {
  const idempotencyKey = rawIdempotencyKey ? scopedIdempotencyKey(workspaceId, callerId, rawIdempotencyKey) : null;
  // One currency per workspace, no conversion: the server owns the currency
  // and base_amount; whatever the client sent for them is ignored (or
  // rejected when it names a different currency).
  const currency = assertWorkspaceCurrency(rawData.original_currency, baseCurrency || await getBaseCurrency(workspaceId));
  const data = { ...rawData, original_currency: currency, base_amount: rawData.original_amount };

  if (idempotencyKey && IDEMPOTENCY_ENABLED) {
    const { data: existing, error: idempErr } = await supabaseAdmin
      .from('ledger_entries')
      .select('*')
      .eq('idempotency_key', idempotencyKey)
      .eq('workspace_id', workspaceId)
      .maybeSingle();

    if (idempErr) {
      logger.error('Idempotency-key lookup failed', { idempotencyKey, workspaceId, error: idempErr.message });
      throw new Error(idempErr.message);
    }

    if (existing) {
      assertSameRequest(existing, rawData);
      return { entry: existing, idempotent: true };
    }
  }

  // A non-admin always records for themselves, but if they explicitly
  // target a proxy member, reject that up front — otherwise the request
  // silently falls through to "caller is not a participant" (422) and the
  // proxy-admin-only rule is never enforced.
  if (!isAdmin && data.contributor_id && data.contributor_id !== callerId) {
    const { data: target, error: tErr } = await supabaseAdmin
      .from('workspace_members')
      .select('is_proxy')
      .eq('id', data.contributor_id)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (tErr) throw new Error(tErr.message);
    if (target?.is_proxy) {
      throw new ForbiddenError('Only admins can record contributions for proxy members');
    }
  }

  const contributorId = isAdmin ? data.contributor_id : callerId;

  const { isProxy } = await validateContributorForContainer({ workspaceId, containerId, contributorId, isAdmin, requireOpenContainer: true });

  if (data.cycle_id) {
    const { data: cycle } = await supabaseAdmin
      .from('container_cycles')
      .select('id')
      .eq('id', data.cycle_id)
      .eq('container_id', containerId)
      .maybeSingle();
    if (!cycle) throw new BusinessRuleError('Cycle does not belong to this container');
  }

  // Recurring pools: the lifecycle worker only counts payments that carry a
  // cycle_id, and the UI never sends one, so every paid member looked overdue
  // and their target was carried forward again each cycle (BUG-008). Contributions
  // without an explicit cycle go to the cycle that is open today. (Non-recurring
  // pools have no cycles, so this finds nothing and the entry stays unlinked.)
  if (!data.cycle_id && data.entry_type === 'contribution') {
    // The workspace's local date, so a payment made at 00:30 on the 1st (local)
    // lands in the cycle that started on the 1st (RISK-004).
    const today = todayInZone(timezone);
    const { data: openCycle } = await supabaseAdmin
      .from('container_cycles')
      .select('id')
      .eq('container_id', containerId)
      .eq('status', 'open')
      .lte('cycle_start', today)
      .gte('cycle_end', today)
      .order('cycle_start', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (openCycle) data.cycle_id = openCycle.id;
  }

  const now    = new Date().toISOString();
  // An admin recording their OWN payment/expense would otherwise be approving
  // themselves. When the workspace has another admin, that entry waits for
  // them; a sole admin (nobody else to ask) is auto-confirmed as before.
  // Admins recording on behalf of other members are still confirmed straight away.
  let status = isAdmin ? 'confirmed' : 'pending';
  if (isAdmin && contributorId === callerId && (await countActiveAdmins(workspaceId)) > 1) {
    status = 'pending';
  }

  let entry;

  if (idempotencyKey && IDEMPOTENCY_ENABLED) {
    // Idempotency-key path: a plain INSERT, backed by the real UNIQUE
    // constraint on idempotency_key. Two concurrent requests sharing a
    // key race on the INSERT itself (not a separate check), and the
    // loser's 23505 is caught below and turned into a clean idempotent
    // replay. This path was independently verified under concurrency
    // (scripts/experiments/m2-idempotency-race.js — 9/9 runs, 0
    // violations) and is unchanged by this fix.
    const { data: inserted, error: entryErr } = await supabaseAdmin
      .from('ledger_entries')
      .insert({
        workspace_id:      workspaceId,
        container_id:      containerId,
        cycle_id:          data.cycle_id || null,
        entry_type:        data.entry_type,
        contributor_id:    contributorId,
        original_amount:   data.original_amount,
        original_currency: data.original_currency,
        base_amount:       data.base_amount,
        payment_method:    data.payment_method || null,
        note:              data.note           || null,
        is_crypto:         data.is_crypto      || false,
        idempotency_key:   idempotencyKey,
        status,
        recorded_by:       callerId,
        confirmed_at:      status === 'confirmed' ? now : null,
        confirmed_by:      status === 'confirmed' ? callerId : null,
      })
      .select()
      .single();

    if (entryErr) {
      // Lost an idempotency race: a concurrent request with the same key inserted first.
      // Return that entry (idempotent replay) instead of surfacing a 409.
      if (entryErr.code === '23505') {
        const { data: winner } = await supabaseAdmin
          .from('ledger_entries').select('*')
          .eq('idempotency_key', idempotencyKey).eq('workspace_id', workspaceId).maybeSingle();
        if (winner) {
          assertSameRequest(winner, data, contributorId);
          return { entry: winner, idempotent: true };
        }
      }
      rethrowContainerClosed(entryErr);
      throw new Error(entryErr.message);
    }
    entry = inserted;
  } else {
    // No idempotency key: the 10-minute duplicate-detection window has
    // no database constraint behind it, so the check and the insert
    // must happen atomically under a lock, or two concurrent identical
    // submissions (e.g. a double-tapped submit button) both pass the
    // check and both insert. create_ledger_entry_checked takes a
    // pg_advisory_xact_lock keyed on (container_id, contributor_id)
    // around the check-then-insert so concurrent callers for the same
    // contributor serialize instead of racing past the check. See
    // migrations/004_fix_ledger_entry_duplicate_check_race.sql.
    const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc('create_ledger_entry_checked', {
      p_workspace_id:      workspaceId,
      p_container_id:      containerId,
      p_cycle_id:          data.cycle_id || null,
      p_entry_type:        data.entry_type,
      p_contributor_id:    contributorId,
      p_original_amount:   data.original_amount,
      p_original_currency: data.original_currency,
      p_base_amount:       data.base_amount,
      p_payment_method:    data.payment_method || null,
      p_note:              data.note           || null,
      p_is_crypto:         data.is_crypto      || false,
      p_status:            status,
      p_recorded_by:       callerId,
      p_confirmed_at:      status === 'confirmed' ? now : null,
      p_confirmed_by:      status === 'confirmed' ? callerId : null,
      p_dup_window:        '10 minutes',
      p_force:             !!force,
    });

    if (rpcErr) { rethrowContainerClosed(rpcErr); throw new Error(rpcErr.message); }

    if (rpcResult.duplicate) {
      throw new ConflictError('Possible duplicate contribution detected within the last 10 minutes. Use ?force=true to override.', { existing_entry_id: rpcResult.existing_entry_id });
    }
    entry = rpcResult.entry;
  }

  if (isProxy) {
    await supabaseAdmin.from('proxy_actions').insert({
      workspace_id:    workspaceId,
      proxy_member_id: contributorId,
      managed_by_id:   callerId,
      action_type:     'ledger_entry',
      target_id:       entry.id,
      action_details:  { amount: data.original_amount, currency: data.original_currency },
    });
  }

  if (status === 'pending') {
    const { data: admins } = await supabaseAdmin
      .from('workspace_members')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('role', 'admin')
      .eq('is_active', true);

    await notification.send({
      type:          'contribution_submitted',
      workspaceId,
      recipientIds:  (admins || []).map((a) => a.id),
      // Points at the container: an entry id alone can't be turned into a page URL.
      referenceType: 'container',
      referenceId:   containerId,
      variables: {
        actor:     actorDisplayName,
        amount:    `${data.original_amount} ${data.original_currency}`,
        container: await getContainerName(containerId),
      },
    });
  }

  await audit.log({
    ...actorCtx,
    action:     status === 'confirmed' ? AUDIT_ACTIONS.LEDGER_CONFIRMED : AUDIT_ACTIONS.LEDGER_SUBMITTED,
    targetType: 'ledger_entry',
    targetId:   entry.id,
    metadata:   await ledgerAuditMetadata({ containerId, contributorId, amount: data.original_amount, currency: data.original_currency }),
  });

  return { entry, idempotent: false };
}

async function updateEntry({ workspaceId, containerId, entryId, data, isAdmin, callerId, baseCurrency }) {
  const { data: entry, error: fetchErr } = await supabaseAdmin
    .from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!entry) throw new NotFoundError('Ledger entry not found');
  if (entry.status !== 'pending') throw new BusinessRuleError('Only pending entries can be edited');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('You can only edit your own entries');
  if (!isAdmin && data.contributor_id !== undefined) throw new ForbiddenError('Only admins can change the contributor');

  // Reassigning contributor_id used to skip validation entirely (Zod only
  // checked it was a UUID) — an admin could move a pending entry onto a
  // workspace member who isn't even a participant in this container, has
  // money tracking disabled, or is a proxy member. createEntry already
  // runs this exact check when an entry is first recorded; a reassignment
  // is no different and needs the same guarantee to hold.
  if (isAdmin && data.contributor_id !== undefined && data.contributor_id !== entry.contributor_id) {
    await validateContributorForContainer({
      workspaceId, containerId, contributorId: data.contributor_id, isAdmin,
    });
  }

  const allowedFields = isAdmin
    ? ['original_amount','original_currency','base_amount','payment_method','note','contributor_id']
    : ['original_amount','original_currency','base_amount','payment_method','note'];

  const updates = {};
  for (const field of allowedFields) {
    if (data[field] !== undefined && data[field] !== null) updates[field] = data[field];
  }

  // Currency is the workspace's; base_amount always mirrors the amount.
  // Previously editing the amount left base_amount (what totals use) stale.
  if (data.original_currency !== undefined && data.original_currency !== null) {
    assertWorkspaceCurrency(data.original_currency, baseCurrency || await getBaseCurrency(workspaceId));
  }
  delete updates.original_currency;
  delete updates.base_amount;
  if (updates.original_amount !== undefined) {
    updates.base_amount = updates.original_amount;
  }

  if (!Object.keys(updates).length) return entry;

  const { data: updated, error } = await supabaseAdmin.from('ledger_entries').update(updates).eq('id', entryId).select().single();
  if (error) throw new Error(error.message);

  return updated;
}

async function deleteEntry({ containerId, entryId, isAdmin, callerId, actorCtx }) {
  const { data: entry, error: fetchErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('id, status, contributor_id, original_amount, original_currency')
    .eq('id', entryId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!entry) throw new NotFoundError('Ledger entry not found');

  if (!['pending', 'proof_uploaded'].includes(entry.status)) {
    throw new BusinessRuleError('Only pending or proof-uploaded entries can be deleted. Use corrections to adjust confirmed entries.');
  }

  if (!isAdmin && entry.contributor_id !== callerId) {
    throw new ForbiddenError('You can only delete your own entries');
  }

  const { error: delErr } = await supabaseAdmin
    .from('ledger_entries')
    .delete()
    .eq('id', entryId)
    .eq('container_id', containerId);

  if (delErr) throw new Error(delErr.message);

  await audit.log({
    ...actorCtx,
    action:     AUDIT_ACTIONS.LEDGER_DELETED,
    targetType: 'ledger_entry',
    targetId:   entryId,
    metadata:   await ledgerAuditMetadata({ containerId, contributorId: entry.contributor_id, amount: entry.original_amount, currency: entry.original_currency }),
  });
}

async function getLedgerSummary({ workspaceId, containerId, isAdmin, callerId }) {
  let query = supabaseAdmin
    .from('ledger_entries')
    .select('status, base_amount, entry_type')
    .eq('workspace_id', workspaceId)
    .eq('container_id', containerId);

  if (!isAdmin) query = query.eq('contributor_id', callerId);

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const entries = data || [];

  // "confirmed" here means PAID_STATUSES (confirmed + resolved), not just
  // status === 'confirmed' — a resolved dispute is still money the
  // contributor has credit for. See constants/ledger-status.js.
  const confirmed     = entries.filter((e) => PAID_STATUSES.includes(e.status));
  const pending       = entries.filter((e) => e.status === 'pending');
  const proofUploaded = entries.filter((e) => e.status === 'proof_uploaded');
  const disputed      = entries.filter((e) => e.status === 'disputed');

  // Credits only: an expense is money out, never part of what was paid in.
  const sum = sumCredits;

  return {
    confirmed_count:        confirmed.length,
    confirmed_base_total:   sum(confirmed),
    pending_count:          pending.length + proofUploaded.length,
    pending_base_total:     sum([...pending, ...proofUploaded]),
    disputed_count:         disputed.length,
    disputed_base_total:    sum(disputed),
    total_count:            entries.length,
    total_base_amount:      sum(entries),
    spent_base_total:       sumSpend(confirmed),
  };
}

async function getUploadProofUrl({ workspaceId, containerId, entryId, isAdmin, callerId, filename, contentType, fileSize }) {
  const { data: entry } = await supabaseAdmin.from('ledger_entries').select('contributor_id').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  return generateUploadUrl({ workspaceId, folder: `proofs/${entryId}`, filename, contentType, fileSize, fileType: 'proof' });
}

async function confirmProof({ workspaceId, containerId, entryId, isAdmin, callerId, filePayload, actorDisplayName }) {
  const { data: entry } = await supabaseAdmin.from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  // Verify the uploaded file's actual bytes match its declared content
  // type before trusting it as proof.
  assertUploadPath(filePayload.file_path, `workspaces/${workspaceId}/proofs/${entryId}/`);
  await verifyUploadedFile(filePayload.file_path, filePayload.mime_type);

  const fileObject    = { url: filePayload.file_path, name: filePayload.name, size: filePayload.size, mime_type: filePayload.mime_type, uploaded_by: callerId, uploaded_at: new Date().toISOString() };
  const currentProofs = Array.isArray(entry.proofs) ? entry.proofs : [];
  const newStatus     = entry.status === 'pending' ? 'proof_uploaded' : entry.status;

  const { data: updated, error } = await supabaseAdmin
    .from('ledger_entries')
    .update({ proofs: [...currentProofs, fileObject], status: newStatus })
    .eq('id', entryId)
    .select()
    .single();

  if (error) throw new Error(error.message);

  if (newStatus === 'proof_uploaded') {
    const { data: admins } = await supabaseAdmin.from('workspace_members').select('id').eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true);
    // A proof arriving on an existing pending entry is a different event from a new submission:
    // it gets its own type, with the real amount and container name. dedupKey makes a retried
    // request (or a double-fired confirmProof) notify each admin once per entry.
    await notification.send({
      type:          'proof_uploaded',
      workspaceId,
      recipientIds:  (admins || []).map((a) => a.id),
      referenceType: 'container',
      referenceId:   containerId,
      dedupKey:      `proof_uploaded:${entryId}`,
      variables: {
        actor:     actorDisplayName,
        amount:    `${entry.original_amount} ${entry.original_currency}`,
        container: await getContainerName(containerId),
      },
    });
  }

  return updated;
}

async function confirmEntry({ workspaceId, containerId, entryId, actorMemberId, actorCtx }) {
  const { data: entry } = await supabaseAdmin
    .from('ledger_entries')
    .select('*, containers!ledger_entries_container_id_fkey(deleted_at)')
    .eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!['pending','proof_uploaded'].includes(entry.status)) throw new BusinessRuleError('Only pending or proof_uploaded entries can be confirmed');

  // EP-12b: nothing is confirmed into a deleted container. (A completed or archived
  // container may still settle entries that were submitted before it closed.)
  if (entry.containers?.deleted_at) {
    throw new ConflictError('This container has been deleted. Restore it before confirming payments.');
  }

  // Four-eyes: an admin cannot approve their own payment when another admin
  // exists. (A sole admin can, otherwise nobody could ever confirm it.)
  if (entry.contributor_id === actorMemberId && (await countActiveAdmins(workspaceId)) > 1) {
    throw new ForbiddenError('Another admin needs to confirm your own payment.');
  }

  // Conditional on the status we just read: two admins confirming at the same
  // moment (or confirming while the member deletes/edits) no longer both
  // "succeed" — the loser matches no row and gets a clear conflict.
  const { data: updated, error } = await supabaseAdmin
    .from('ledger_entries')
    .update({ status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: actorMemberId })
    .eq('id', entryId)
    .eq('status', entry.status)
    .select()
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!updated) throw new ConflictError('This entry was just changed by someone else. Refresh and try again.');

  await notification.send({ type: 'contribution_confirmed', workspaceId, recipientIds: [entry.contributor_id], referenceType: 'container', referenceId: containerId, variables: { amount: `${entry.original_amount} ${entry.original_currency}`, container: await getContainerName(containerId) } });
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CONFIRMED, targetType: 'ledger_entry', targetId: entryId, metadata: await ledgerAuditMetadata({ containerId, contributorId: entry.contributor_id, amount: entry.original_amount, currency: entry.original_currency }) });

  return updated;
}

// Admin "not accepted": a pending/proof_uploaded entry that is wrong or never
// arrived. It used to be impossible to refuse one — the only options were to
// confirm it or wait for the member to delete it. The row is kept (status
// 'reversed', excluded from every total) so the history is not lost.
async function rejectEntry({ workspaceId, containerId, entryId, reason, actorMemberId, actorCtx }) {
  const { data: entry } = await supabaseAdmin.from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!['pending','proof_uploaded'].includes(entry.status)) {
    throw new BusinessRuleError('Only pending entries can be rejected. Use a correction or dispute for a confirmed payment.');
  }
  if (entry.contributor_id === actorMemberId && (await countActiveAdmins(workspaceId)) > 1) {
    throw new ForbiddenError('Another admin needs to review your own payment.');
  }

  const { data: updated, error } = await supabaseAdmin
    .from('ledger_entries')
    .update({ status: 'reversed' })
    .eq('id', entryId)
    .eq('status', entry.status)
    .select()
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!updated) throw new ConflictError('This entry was just changed by someone else. Refresh and try again.');

  await notification.send({
    type: 'contribution_rejected', workspaceId, recipientIds: [entry.contributor_id],
    referenceType: 'container', referenceId: containerId,
    variables: { amount: `${entry.original_amount} ${entry.original_currency}`, container: await getContainerName(containerId), reason: reason || '' },
  });
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_REJECTED, targetType: 'ledger_entry', targetId: entryId, metadata: { ...(await ledgerAuditMetadata({ containerId, contributorId: entry.contributor_id, amount: entry.original_amount, currency: entry.original_currency })), reason: reason || null } });

  return updated;
}

// Corrections may only be attached to confirmed entries — non-confirmed
// entries can simply be edited (updateEntry) or deleted (deleteEntry)
// instead.
async function addCorrection({ workspaceId, containerId, entryId, data, actorMemberId, actorCtx, baseCurrency }) {
  assertWorkspaceCurrency(data.original_currency, baseCurrency || await getBaseCurrency(workspaceId));

  const { data: source } = await supabaseAdmin.from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!source) throw new NotFoundError('Entry not found');

  if (source.status !== 'confirmed') {
    throw new BusinessRuleError(
      'Only confirmed entries can be corrected. Pending or proof-uploaded entries can be edited or deleted directly instead.'
    );
  }
  if (!['contribution', 'expense', 'carry_forward'].includes(source.entry_type)) {
    throw new BusinessRuleError('Corrections apply to the original payment or expense, not to another correction.');
  }

  const { data: corrParticipant } = await supabaseAdmin
    .from('container_participants')
    .select('money_enabled')
    .eq('container_id', containerId)
    .eq('workspace_member_id', source.contributor_id)
    .maybeSingle();

  if (!corrParticipant?.money_enabled) {
    throw new BusinessRuleError('Cannot add a correction: money tracking is not enabled for this participant.');
  }

  // What the entry currently counts for = its own amount + earlier confirmed
  // corrections to it. The new correction is the signed difference, so the
  // entry ends up counting for exactly `corrected_amount`.
  const { data: priorCorrections, error: priorErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('base_amount')
    .eq('corrects_entry_id', entryId)
    .in('status', PAID_STATUSES);
  if (priorErr) throw new Error(priorErr.message);

  const effective = sumMoney([source.base_amount, ...(priorCorrections || []).map((c) => c.base_amount)]);
  const delta     = subtractMoney(data.corrected_amount, effective);
  if (delta === 0) {
    throw new BusinessRuleError(`This entry already counts for ${effective}. Enter a different corrected amount.`);
  }

  // A correction of an expense must be spend-signed too, so it is recorded as
  // a (negative or positive) expense row; everything else is a 'correction'.
  const entryType = source.entry_type === 'expense' ? 'expense' : 'correction';

  const now = new Date().toISOString();
  const { data: correction, error } = await supabaseAdmin
    .from('ledger_entries')
    .insert({
      workspace_id: workspaceId, container_id: containerId, entry_type: entryType,
      cycle_id: source.cycle_id || null,
      contributor_id: source.contributor_id, original_amount: delta,
      original_currency: source.original_currency, base_amount: delta,
      note: data.note, status: 'confirmed', recorded_by: actorMemberId,
      corrects_entry_id: entryId, confirmed_at: now, confirmed_by: actorMemberId,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CORRECTED, targetType: 'ledger_entry', targetId: entryId, metadata: { correction_entry_id: correction.id, previous_amount: effective, corrected_amount: data.corrected_amount, ...(await ledgerAuditMetadata({ containerId, contributorId: source.contributor_id })) } });

  return correction;
}

async function getProofUrl({ containerId, entryId, fileIndex, isAdmin, callerId }) {
  const { data: entry } = await supabaseAdmin.from('ledger_entries').select('contributor_id, proofs').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  const proofs = entry.proofs || [];
  if (fileIndex >= proofs.length) throw new NotFoundError(`No proof file at index ${fileIndex}`);

  return generateDownloadUrl(proofs[fileIndex].url, 900);
}

async function deleteProof({ containerId, entryId, proofIndex, isAdmin, callerId }) {
  if (isNaN(proofIndex) || proofIndex < 0) {
    throw new BusinessRuleError('Invalid proof index');
  }

  const { data: entry, error: fetchErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('contributor_id, proofs, status')
    .eq('id', entryId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!entry) throw new NotFoundError('Ledger entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  // Only pending/proof_uploaded entries are freely editable by their
  // owner. Previously this only blocked 'confirmed' — a non-admin could
  // still delete proofs on a 'disputed' or 'resolved' entry (the
  // immutability trigger exempts `proofs` from its lock), which is just
  // as settled/evidentiary as 'confirmed' and should get the same
  // protection.
  if (!isAdmin && !PENDING_STATUSES.includes(entry.status)) {
    throw new ForbiddenError('Only pending entry proofs can be removed by their owner; an admin is required once an entry is confirmed, disputed, or resolved');
  }

  const proofs = Array.isArray(entry.proofs) ? entry.proofs : [];
  if (proofIndex >= proofs.length) throw new NotFoundError(`No proof file at index ${proofIndex}`);

  const updatedProofs = proofs.filter((_, i) => i !== proofIndex);

  const { data: updated, error } = await supabaseAdmin
    .from('ledger_entries')
    .update({ proofs: updatedProofs })
    .eq('id', entryId)
    .select()
    .single();

  if (error) throw new Error(error.message);

  return updated;
}

async function exportLedger({ workspaceId, containerId, from, to }) {
  return exportLedgerCSV({ workspaceId, containerId, from, to });
}

module.exports = {
  listEntries,
  getEntry,
  createEntry,
  updateEntry,
  deleteEntry,
  getLedgerSummary,
  getUploadProofUrl,
  confirmProof,
  confirmEntry,
  rejectEntry,
  addCorrection,
  getProofUrl,
  deleteProof,
  exportLedger,
};
