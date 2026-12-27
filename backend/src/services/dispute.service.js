// src/services/dispute.service.js
//
// Every write goes through a Postgres function so that it is one locked
// transaction (ADR-0010): raise_dispute_atomic, add_dispute_note_atomic and
// resolve_dispute_with_outcome_atomic. The database also enforces that a
// dispute's history cannot be rewritten (trg_disputes_integrity_*).

const crypto = require('crypto');
const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError, BusinessRuleError, ForbiddenError, ConflictError } = require('../utils/errors');
const notification = require('./notification.service');
const audit        = require('./audit.service');
const auditSubject = require('./audit-subject');
const logger       = require('../utils/logger');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');

// Mirrors the cap in add_dispute_note_atomic.
const MAX_NOTES = 200;
const RESOLVED_NOTE_MESSAGE = 'This dispute is resolved. Notes can no longer be added.';
const NOTE_LIMIT_MESSAGE = `A dispute can hold at most ${MAX_NOTES} notes.`;

const OUTCOME_TEXT = {
  payment_valid:   'the payment stands',
  payment_invalid: 'the payment was reversed',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Notes ───────────────────────────────────────────────────────────────────
// Notes are stored as {id, author_id, note, added_at}. The author's display name
// is resolved at read time, only from members of the same workspace.

async function authorNames(workspaceId, notes) {
  const ids = [...new Set((notes || []).map((n) => n.author_id).filter((id) => UUID_RE.test(id || '')))];
  if (ids.length === 0) return new Map();
  const { data, error } = await supabaseAdmin
    .from('workspace_members').select('id, display_name').eq('workspace_id', workspaceId).in('id', ids);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((m) => [m.id, m.display_name]));
}

function presentNotes(disputeId, notes, names) {
  return (Array.isArray(notes) ? notes : []).map((n, position) => ({
    // Notes written before ids existed get one derived from their position,
    // which is stable because notes are append-only.
    id:          n.id || `${disputeId}:${position}`,
    author_id:   n.author_id ?? null,
    member_name: names.get(n.author_id) || 'Former member',
    note:        n.note,
    added_at:    n.added_at,
    created_at:  n.added_at,
  }));
}

// For responses to writes that have already committed: a failed name lookup must
// not report the write as failed (the client would retry it).
async function withPresentedNotes(workspaceId, dispute) {
  if (!dispute || !Array.isArray(dispute.notes)) return dispute;
  let names = new Map();
  try {
    names = await authorNames(workspaceId, dispute.notes);
  } catch (err) {
    logger.error('Dispute note author lookup failed', { dispute_id: dispute.id, error: err.message });
  }
  return { ...dispute, notes: presentNotes(dispute.id, dispute.notes, names) };
}

// Same reasoning for notifications: the dispute change is already committed.
async function notifySafely(payload) {
  try {
    await notification.send(payload);
  } catch (err) {
    logger.error('Dispute notification failed', { type: payload.type, dispute_id: payload.referenceId, error: err.message });
  }
}

// ── Reads ───────────────────────────────────────────────────────────────────

/**
 * Disputes of a workspace, newest first. `raisedBy` limits the result to one
 * member's own disputes. Note bodies are not included (only note_count): the
 * list does not show them.
 */
async function listDisputes({ workspaceId, statusFilter, raisedBy, perPage, offset }) {
  const filtered = (query) => {
    let q = query.eq('workspace_id', workspaceId);
    if (statusFilter) q = q.eq('status', statusFilter);
    if (raisedBy) q = q.eq('raised_by', raisedBy);
    return q;
  };

  const { data, error, count } = await filtered(
    supabaseAdmin.from('disputes').select(`
      *, ledger_entries!ledger_entry_id(original_amount, original_currency, base_amount, status),
      raised_by_member:workspace_members!raised_by(display_name),
      resolved_by_member:workspace_members!resolved_by(display_name)
    `, { count: 'exact' }),
  )
    .order('raised_at', { ascending: false })
    .range(offset, offset + perPage - 1);

  if (error) {
    // PostgREST answers 416 for a page past the end; that is an empty page.
    if (error.code !== 'PGRST103') throw new Error(error.message);
    const total = await filtered(supabaseAdmin.from('disputes').select('id', { count: 'exact', head: true }));
    if (total.error) throw new Error(total.error.message);
    return { disputes: [], count: total.count || 0 };
  }

  const disputes = (data || []).map((d) => {
    const { notes, ledger_entries: entry, raised_by_member: raiser, resolved_by_member: resolver, ...row } = d;
    return {
      ...row,
      original_amount:   entry?.original_amount,
      original_currency: entry?.original_currency,
      base_amount:       entry?.base_amount,
      entry_status:      entry?.status,
      raised_by_name:    raiser?.display_name,
      resolved_by_name:  resolver?.display_name,
      note_count:        Array.isArray(notes) ? notes.length : 0,
    };
  });

  return { disputes, count: count || 0 };
}

async function getDispute({ workspaceId, disputeId, isAdmin, callerId }) {
  const { data: dispute, error } = await supabaseAdmin
    .from('disputes')
    .select(`*, raised_by_member:workspace_members!raised_by(display_name),
      resolved_by_member:workspace_members!resolved_by(display_name)`)
    .eq('id', disputeId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!dispute) throw new NotFoundError('Dispute not found');
  if (!isAdmin && dispute.raised_by !== callerId) throw new ForbiddenError('Access denied');

  // .maybeSingle() + explicit 404 instead of .single(), which threw a raw
  // Postgrest error on a missing referenced entry.
  const { data: entry, error: entryErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('*, contributor:workspace_members!contributor_id(display_name), containers!container_id(name)')
    .eq('id', dispute.ledger_entry_id)
    .maybeSingle();

  if (entryErr) throw new Error(entryErr.message);

  const names = await authorNames(workspaceId, dispute.notes);
  const { raised_by_member: raiser, resolved_by_member: resolver, ...row } = dispute;
  let presentedEntry = null;
  if (entry) {
    const { contributor, containers, ...entryRow } = entry;
    presentedEntry = { ...entryRow, contributor_name: contributor?.display_name, container_name: containers?.name };
  }

  return {
    dispute: {
      ...row,
      notes:            presentNotes(dispute.id, dispute.notes, names),
      raised_by_name:   raiser?.display_name,
      resolved_by_name: resolver?.display_name,
    },
    entry: presentedEntry,
  };
}

// ── Writes ──────────────────────────────────────────────────────────────────

// raise_dispute_atomic inserts the dispute row and updates the ledger
// entry's status inside one Postgres transaction.
async function raiseDispute({ workspaceId, containerId, entryId, reason, callerId, isAdmin, actorDisplayName, actorCtx }) {
  const { data: entry } = await supabaseAdmin
    .from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Ledger entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('You can only dispute your own entries');
  // A pending entry has not been accepted by an admin yet, so there is
  // nothing to dispute — and disputing it then "resolving" it used to be a way
  // to get an unconfirmed payment counted as paid without anyone confirming it.
  if (entry.status !== 'confirmed') throw new BusinessRuleError('Only confirmed payments can be disputed. A pending payment can simply be edited, deleted or rejected.');

  const { data: dispute, error: rpcErr } = await supabaseAdmin.rpc('raise_dispute_atomic', {
    p_workspace_id:    workspaceId,
    p_ledger_entry_id: entryId,
    p_raised_by:       callerId,
    p_reason:          reason,
  });
  if (rpcErr) {
    const m = rpcErr.message || '';
    if (rpcErr.code === '23505' || m.includes('DISPUTE_ALREADY_OPEN')) throw new ConflictError('This entry already has an open dispute');
    if (m.includes('ENTRY_NOT_DISPUTABLE')) throw new BusinessRuleError('Only confirmed payments can be disputed.');
    if (m.includes('ENTRY_NOT_FOUND')) throw new NotFoundError('Ledger entry not found');
    throw new Error(m);
  }

  const { data: admins, error: adminsErr } = await supabaseAdmin
    .from('workspace_members').select('id').eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true);
  if (adminsErr) logger.error('Dispute notification recipients lookup failed', { dispute_id: dispute.id, error: adminsErr.message });

  const [disputeContainerName, disputeContributorName] = await Promise.all([auditSubject.containerName(containerId), auditSubject.memberName(entry.contributor_id)]);

  await notifySafely({
    type:          'contribution_disputed',
    workspaceId,
    recipientIds:  (admins || []).map((a) => a.id),
    referenceType: 'dispute',
    referenceId:   dispute.id,
    variables:     { actor: actorDisplayName, amount: `${entry.original_amount} ${entry.original_currency}`, container: disputeContainerName || 'this pool' },
  });
  await audit.log({
    ...actorCtx, action: AUDIT_ACTIONS.DISPUTE_RAISED, targetType: 'dispute', targetId: dispute.id,
    metadata: {
      container_name: disputeContainerName, contributor_name: disputeContributorName,
      amount: `${entry.original_amount} ${entry.original_currency}`,
      ledger_entry_id: entryId, container_id: containerId,
    },
  });

  return { dispute, entry: { ...entry, status: 'disputed' } };
}

// DEPLOY SHIM: delete once migrations/009 is applied everywhere.
// Pushes to main deploy at once, while migrations are applied by hand. Until 009
// is in, add_dispute_note_atomic does not exist, so notes are written the previous
// way (which can drop one of two simultaneous notes) instead of failing.
async function appendNoteWithoutMigration009({ workspaceId, disputeId, note, callerId }) {
  logger.error('add_dispute_note_atomic is missing: apply migrations/009_disputes_remediation.sql', { dispute_id: disputeId });
  const { data: current, error } = await supabaseAdmin
    .from('disputes').select('notes, status').eq('id', disputeId).eq('workspace_id', workspaceId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!current) throw new NotFoundError('Dispute not found');
  if (current.status !== 'open') throw new BusinessRuleError(RESOLVED_NOTE_MESSAGE);
  const notes = Array.isArray(current.notes) ? current.notes : [];
  if (notes.length >= MAX_NOTES) throw new BusinessRuleError(NOTE_LIMIT_MESSAGE);

  const added = { id: crypto.randomUUID(), author_id: callerId, note, added_at: new Date().toISOString() };
  const { data: updated, error: updateErr } = await supabaseAdmin
    .from('disputes').update({ notes: [...notes, added] })
    .eq('id', disputeId).eq('workspace_id', workspaceId).eq('status', 'open')
    .select().maybeSingle();
  if (updateErr) throw new Error(updateErr.message);
  if (!updated) throw new BusinessRuleError(RESOLVED_NOTE_MESSAGE);
  return updated;
}

async function addDisputeNote({ workspaceId, disputeId, note, isAdmin, callerId }) {
  const { data: dispute } = await supabaseAdmin
    .from('disputes').select('raised_by').eq('id', disputeId).eq('workspace_id', workspaceId).maybeSingle();
  if (!dispute) throw new NotFoundError('Dispute not found');
  if (!isAdmin && dispute.raised_by !== callerId) throw new ForbiddenError('Access denied');

  // One locked statement in the database: concurrent notes cannot overwrite each
  // other, and nothing can be added once the dispute is resolved.
  const { data: updated, error } = await supabaseAdmin.rpc('add_dispute_note_atomic', {
    p_workspace_id: workspaceId,
    p_dispute_id:   disputeId,
    p_author_id:    callerId,
    p_note:         note,
  });
  // PGRST202: PostgREST knows no such function.
  if (error?.code === 'PGRST202') {
    return withPresentedNotes(workspaceId, await appendNoteWithoutMigration009({ workspaceId, disputeId, note, callerId }));
  }
  if (error) {
    const m = error.message || '';
    if (m.includes('DISPUTE_NOT_OPEN')) throw new BusinessRuleError(RESOLVED_NOTE_MESSAGE);
    if (m.includes('NOTE_LIMIT_REACHED')) throw new BusinessRuleError(NOTE_LIMIT_MESSAGE);
    if (m.includes('NOT_A_PARTICIPANT')) throw new ForbiddenError('Access denied');
    if (m.includes('DISPUTE_NOT_FOUND')) throw new NotFoundError('Dispute not found');
    throw new Error(m);
  }

  return withPresentedNotes(workspaceId, updated);
}

// resolve_dispute_with_outcome_atomic records the decision, updates the ledger
// entry and (for payment_invalid) writes the reversal in one transaction.
async function resolveDispute({ workspaceId, disputeId, resolutionNote, outcome, resolvedByMemberId, actorCtx }) {
  const { data: dispute } = await supabaseAdmin
    .from('disputes')
    .select('*, ledger_entries!ledger_entry_id(container_id, contributor_id, original_amount, original_currency, containers!container_id(name))')
    .eq('id', disputeId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!dispute) throw new NotFoundError('Dispute not found');
  if (dispute.status !== 'open') throw new BusinessRuleError('Dispute is already resolved');

  const containerName = dispute.ledger_entries?.containers?.name || 'a container';

  const { data: result, error: rpcErr } = await supabaseAdmin.rpc('resolve_dispute_with_outcome_atomic', {
    p_dispute_id:      disputeId,
    p_resolution_note: resolutionNote,
    p_resolved_by:     resolvedByMemberId,
    p_resolved_at:     new Date().toISOString(),
    p_outcome:         outcome,
  });
  if (rpcErr) {
    const m = rpcErr.message || '';
    if (m.includes('DISPUTE_NOT_OPEN')) throw new BusinessRuleError('Dispute is already resolved');
    if (m.includes('RESOLVER_NOT_ADMIN')) throw new ForbiddenError('Only an admin can resolve a dispute');
    if (m.includes('INVALID_OUTCOME')) throw new BusinessRuleError('outcome must be payment_valid or payment_invalid');
    throw new Error(m);
  }
  const { reversal_entry_id: reversalEntryId, ...updated } = result || {};

  await notifySafely({
    type:          'dispute_resolved',
    workspaceId,
    recipientIds:  [dispute.raised_by],
    referenceType: 'dispute',
    referenceId:   disputeId,
    variables:     { container: containerName, outcome: OUTCOME_TEXT[outcome] },
  });
  const disputed = dispute.ledger_entries;
  const contributorName = await auditSubject.memberName(disputed?.contributor_id);
  await audit.log({
    ...actorCtx, action: AUDIT_ACTIONS.DISPUTE_RESOLVED, targetType: 'dispute', targetId: disputeId,
    metadata: {
      container_name:    disputed?.containers?.name || null,
      contributor_name:  contributorName,
      amount:            disputed?.original_amount != null ? `${disputed.original_amount} ${disputed.original_currency}` : null,
      outcome:           outcome === 'payment_invalid' ? 'Payment ruled invalid' : 'Payment confirmed valid',
      // ids for tracing; the activity feed does not show them
      ledger_entry_id:   dispute.ledger_entry_id,
      container_id:      disputed?.container_id,
      reversal_entry_id: reversalEntryId ?? null,
    },
  });

  return withPresentedNotes(workspaceId, updated);
}

module.exports = { listDisputes, getDispute, raiseDispute, addDisputeNote, resolveDispute, MAX_NOTES };
