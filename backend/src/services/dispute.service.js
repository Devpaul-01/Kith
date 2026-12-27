// src/services/dispute.service.js
//
// Preserves the atomic RPC usage for raise/resolve and the 404-not-500
// fix on the entry lookup.

const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError, BusinessRuleError, ForbiddenError, ConflictError } = require('../utils/errors');
const notification = require('./notification.service');
const audit        = require('./audit.service');
const auditSubject = require('./audit-subject');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');

async function listDisputes({ workspaceId, statusFilter, perPage, offset }) {
  let query = supabaseAdmin
    .from('disputes')
    .select(`
      *, ledger_entries!ledger_entry_id(original_amount, original_currency, base_amount, status),
      raised_by_member:workspace_members!raised_by(display_name),
      resolved_by_member:workspace_members!resolved_by(display_name)
    `, { count: 'exact' })
    .eq('workspace_id', workspaceId)
    .order('raised_at', { ascending: false })
    .range(offset, offset + perPage - 1);

  if (statusFilter) query = query.eq('status', statusFilter);

  const { data, error, count } = await query;
  if (error) throw new Error(error.message);

  const disputes = (data || []).map((d) => ({
    ...d,
    original_amount:   d.ledger_entries?.original_amount,
    original_currency: d.ledger_entries?.original_currency,
    base_amount:       d.ledger_entries?.base_amount,
    entry_status:      d.ledger_entries?.status,
    raised_by_name:    d.raised_by_member?.display_name,
    resolved_by_name:  d.resolved_by_member?.display_name,
    ledger_entries: undefined, raised_by_member: undefined, resolved_by_member: undefined,
  }));

  return { disputes, count: count || 0 };
}

async function getDispute({ workspaceId, disputeId, isAdmin, callerId }) {
  const { data: dispute, error } = await supabaseAdmin
    .from('disputes')
    .select('*, raised_by_member:workspace_members!raised_by(display_name)')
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
    .select('*, contributor:workspace_members!contributor_id(display_name)')
    .eq('id', dispute.ledger_entry_id)
    .maybeSingle();

  if (entryErr) throw new Error(entryErr.message);

  return {
    dispute: { ...dispute, raised_by_name: dispute.raised_by_member?.display_name, raised_by_member: undefined },
    entry:   entry ? { ...entry, contributor_name: entry.contributor?.display_name, contributor: undefined } : null,
  };
}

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

  const { data: disputeData, error: rpcErr } = await supabaseAdmin.rpc('raise_dispute_atomic', {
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
  const dispute = disputeData;

  const { data: admins } = await supabaseAdmin
    .from('workspace_members').select('id').eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true);

  const [disputeContainerName, disputeContributorName] = await Promise.all([auditSubject.containerName(containerId), auditSubject.memberName(entry.contributor_id)]);

  await notification.send({
    type:          'contribution_disputed',
    workspaceId,
    recipientIds:  (admins || []).map((a) => a.id),
    referenceType: 'dispute',
    referenceId:   dispute.id,
    variables:     { actor: actorDisplayName, amount: `${entry.original_amount} ${entry.original_currency}`, container: disputeContainerName || 'this pool' },
  });
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.DISPUTE_RAISED, targetType: 'dispute', targetId: dispute.id, metadata: { container_name: disputeContainerName, contributor_name: disputeContributorName, amount: `${entry.original_amount} ${entry.original_currency}` } });

  return { dispute, entry: { ...entry, status: 'disputed' } };
}

async function addDisputeNote({ workspaceId, disputeId, note, isAdmin, callerId }) {
  const { data: dispute } = await supabaseAdmin
    .from('disputes').select('*').eq('id', disputeId).eq('workspace_id', workspaceId).maybeSingle();
  if (!dispute) throw new NotFoundError('Dispute not found');
  if (!isAdmin && dispute.raised_by !== callerId) throw new ForbiddenError('Access denied');

  const newNote  = { author_id: callerId, note, added_at: new Date().toISOString() };
  const newNotes = [...(Array.isArray(dispute.notes) ? dispute.notes : []), newNote];

  const { data: updated, error } = await supabaseAdmin
    .from('disputes').update({ notes: newNotes }).eq('id', disputeId).select().single();
  if (error) throw new Error(error.message);

  return updated;
}

// resolve_dispute_atomic updates the dispute and the ledger entry's
// status inside one Postgres transaction.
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

  const now = new Date().toISOString();
  // payment_invalid also writes a reversal row in the same transaction so the
  // disputed money stops counting as paid (migrations/001_schema.sql).
  const { data: updatedData, error: rpcErr } = await supabaseAdmin.rpc('resolve_dispute_with_outcome_atomic', {
    p_dispute_id:      disputeId,
    p_resolution_note: resolutionNote,
    p_resolved_by:     resolvedByMemberId,
    p_resolved_at:     now,
    p_outcome:         outcome,
  });
  if (rpcErr) {
    const m = rpcErr.message || '';
    if (m.includes('DISPUTE_NOT_OPEN')) throw new BusinessRuleError('Dispute is already resolved');
    if (m.includes('INVALID_OUTCOME')) throw new BusinessRuleError('outcome must be payment_valid or payment_invalid');
    throw new Error(m);
  }
  const updated = updatedData;

  await notification.send({
    type:          'dispute_resolved',
    workspaceId,
    recipientIds:  [dispute.raised_by],
    referenceType: 'dispute',
    referenceId:   disputeId,
    variables:     { container: containerName },
  });
  const disputed = dispute.ledger_entries;
  const contributorName = await auditSubject.memberName(disputed?.contributor_id);
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.DISPUTE_RESOLVED, targetType: 'dispute', targetId: disputeId, metadata: { container_name: disputed?.containers?.name || null, contributor_name: contributorName, amount: disputed?.original_amount != null ? `${disputed.original_amount} ${disputed.original_currency}` : null, outcome: outcome === 'payment_invalid' ? 'Payment ruled invalid' : 'Payment confirmed valid' } });

  return updated;
}

module.exports = { listDisputes, getDispute, raiseDispute, addDisputeNote, resolveDispute };
