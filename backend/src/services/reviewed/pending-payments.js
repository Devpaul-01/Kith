// Confirm many pending contributions in one reviewed action. Every entry passes
// the same eligibility checks and guarded update as a single confirmation.
const { supabaseAdmin, read, readContainer, unavailable } = require('./shared');
const { BusinessRuleError, ConflictError } = require('../../utils/errors');
const logger = require('../../utils/logger');

const MAX_ENTRIES = 20;
// Rows examined while filling a card, so ineligible ones cannot make it unbounded.
const SCAN_LIMIT = 60;
const INELIGIBLE = ['NOT_FOUND', 'BUSINESS_RULE_VIOLATION'];

const ledgerService = () => require('../ledger.service');
const readEntry = ({ workspaceId, callerId, userId }, containerId, entryId) => ledgerService()
  .getEntryConfirmationContext({ workspaceId, containerId, entryId, callerId, userId, isAdmin: true });

async function load({ workspaceId, callerId, userId, ids }) {
  const container = await readContainer({ workspaceId, containerId: ids.container_id });
  if (container.status !== 'active' || !container.enable_money) {
    throw new BusinessRuleError('Payments can only be confirmed in an active container that tracks money');
  }
  const pending = await read(supabaseAdmin.from('ledger_entries').select('id')
    .eq('workspace_id', workspaceId).eq('container_id', ids.container_id).eq('entry_type', 'contribution')
    .in('status', ['pending', 'proof_uploaded']).order('recorded_at', { ascending: true }).order('id'));
  if (!pending.length) throw new BusinessRuleError('There are no pending payments here');
  const disputed = new Set((await read(supabaseAdmin.from('disputes').select('ledger_entry_id')
    .eq('workspace_id', workspaceId).eq('status', 'open'))).map((row) => row.ledger_entry_id));

  const entries = [];
  let currency = null;
  let ineligible = 0;
  let inDispute = 0;
  let scanned = 0;
  for (const row of pending) {
    if (entries.length >= MAX_ENTRIES || scanned >= SCAN_LIMIT) break;
    scanned += 1;
    if (disputed.has(row.id)) { inDispute += 1; continue; }
    let entry;
    try { entry = await readEntry({ workspaceId, callerId, userId }, ids.container_id, row.id); } catch (err) {
      if (!INELIGIBLE.includes(err.code)) throw err;
      ineligible += 1;
      continue;
    }
    currency = entry.base_currency;
    entries.push({ id: row.id, member_id: entry.contributor_id, name: entry.contributor_display_name.slice(0, 40),
      amount: String(entry.base_amount), has_proof: entry.status === 'proof_uploaded' });
  }
  if (!entries.length) throw new BusinessRuleError('None of the pending payments here can be confirmed together');
  const total = (entries.reduce((sum, entry) => sum + Math.round(Number(entry.amount) * 100), 0) / 100).toFixed(2);
  return { container_name: container.name, currency, entries, total,
    in_dispute: inDispute, not_eligible: ineligible, not_included: pending.length - scanned };
}

async function apply(caller) {
  const { workspaceId, callerId, userId, ids, view, actorCtx } = caller;
  let conflicts = 0;
  for (const reviewed of view.entries) {
    try {
      const current = await readEntry({ workspaceId, callerId, userId }, ids.container_id, reviewed.id);
      if (current.contributor_id !== reviewed.member_id || String(current.base_amount) !== reviewed.amount) {
        throw new ConflictError('The payment changed since it was reviewed');
      }
      await ledgerService().confirmEntry({ workspaceId, containerId: ids.container_id, entryId: reviewed.id,
        actorMemberId: callerId, actorCtx, reviewedConfirmation: { userId, isAdmin: true, expected: current } });
    } catch (err) {
      if (['CONFLICT', ...INELIGIBLE].includes(err.code)) conflicts += 1;
      logger.warn('Agent bulk confirmation skipped an entry', { entryId: reviewed.id, errorCode: err.code });
    }
  }
  // Count what the database says happened, not what the calls returned.
  const confirmed = await read(supabaseAdmin.from('ledger_entries').select('id')
    .eq('workspace_id', workspaceId).eq('container_id', ids.container_id).eq('status', 'confirmed')
    .eq('confirmed_by', callerId).in('id', view.entries.map((entry) => entry.id)));
  if (!confirmed.length) {
    if (conflicts === view.entries.length) throw new ConflictError('These payments changed since they were reviewed');
    throw unavailable();
  }
  return { target_id: ids.container_id, confirmed_count: confirmed.length, requested_count: view.entries.length };
}

/** Proof only when every listed payment is confirmed by this admin. */
async function reconcile({ workspaceId, callerId, ids, view }) {
  const confirmed = await read(supabaseAdmin.from('ledger_entries').select('id')
    .eq('workspace_id', workspaceId).eq('container_id', ids.container_id).eq('status', 'confirmed')
    .eq('confirmed_by', callerId).in('id', view.entries.map((entry) => entry.id)));
  if (confirmed.length !== view.entries.length) return null;
  return { target_id: ids.container_id, confirmed_count: confirmed.length, requested_count: view.entries.length };
}

module.exports = { reconcile, load, apply, MAX_ENTRIES };
