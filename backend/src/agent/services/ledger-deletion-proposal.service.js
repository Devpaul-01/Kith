const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { normalizeSelfLedgerAmount, projectEntryProofs } = require('../../validators/ledger.validator');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, deletionTargetSchema, deletionArgumentsSchema, deletionContextSchema, deletionResultSchema,
  deletionContextMatches, deletionParametersFromSelection, deletionPlan, deletionResultMatches,
  DELETE_ENTRY_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const deleteLedgerEntryDefinition = Object.freeze({
  name: 'delete_ledger_entry', tier: 4, minRole: 'member',
  description: 'Propose permanently deleting the unconfirmed contribution explicitly selected for this message. Takes no arguments: the target comes only from the current selection. A member may delete only their own entry; an admin may delete any eligible entry. The entry must be a pending or proof-uploaded, non-crypto, base-currency contribution in an active money-enabled container, with no linked dispute or correction. Confirmed, disputed and resolved entries are immutable ledger records and cannot be deleted; to change a confirmed contribution an admin can add a separate correction instead. The full Tier 4 card shows the exact entry, its attached proof records (name, size, type, uploader and time, never file paths) and the counts that will be removed. Deleting removes the entry and its proof records; stored proof files are not deleted by this action. Separate approval requires a distinct authenticated typed confirm request before execution; chat text never approves or confirms. Other selections, history, search candidates and IDs in prose cannot choose a target. Expenses, foreign currency, crypto, bulk deletion and force or hard-delete overrides are unavailable.',
  parameterSchema: deletionArgumentsSchema,
});
const definitions = Object.freeze([deleteLedgerEntryDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context);
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role || !deletionContextMatches(selection)) {
    throw new ForbiddenError('Ledger deletion must use the authenticated member and reviewed entry');
  }
}
async function readSelection({ context, containerId, entryId }) {
  assertAgentContext(context);
  const target = deletionTargetSchema.safeParse({ container_id: containerId, entry_id: entryId });
  if (!target.success) throw new ValidationError('Invalid ledger deletion selection');
  const ledger = require('../../services/ledger.service');
  const selected = deletionContextSchema.safeParse(await ledger.getDeletionContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, entryId: target.data.entry_id,
    callerId: context.member.id, userId: context.userId, isAdmin: context.member.role === 'admin',
  }));
  if (!selected.success || selected.data.container_id !== target.data.container_id
      || selected.data.entry_id !== target.data.entry_id) {
    throw new AppError('Deletion information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectLedgerDeletion({ context, containerId, entryId }) {
  assertAgentContext(context);
  await assertCurrentActor(context);
  return Object.freeze(await readSelection({ context, containerId, entryId }));
}
function parseDeletion(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== deleteLedgerEntryDefinition.name) throw new ValidationError('Invalid ledger deletion proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context);
  const expected = deletionContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id, entryId: expected.entry_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Deletion eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed entry or context changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999Z';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: maxTimestamp },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: proposal.after,
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('Entry details are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context);
  const selected = deletionContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !deletionArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected unconfirmed contribution is required');
  }
  assertSelection(context, selected.data);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: DELETE_ENTRY_SUMMARY,
    parameters: deletionParametersFromSelection(selected.data), before: selected.data,
    after: deletionPlan(selected.data), secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context);
  await revalidateSelection({ context, selection: parseDeletion(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context);
  const parsed = parseDeletion(proposal);
  assertSelection(context, parsed.before);
  const ledger = require('../../services/ledger.service');
  const raw = await ledger.deleteReviewedEntry({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, entryId: parsed.parameters.entry_id,
    actorMemberId: context.member.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
    reviewedDeletion: { userId: context.userId, isAdmin: context.member.role === 'admin', expected: parsed.before },
  });
  const entry = raw?.entry;
  // Stored proof paths are projected away; only counts and the digest are reported.
  const projected = projectEntryProofs(entry?.proofs);
  const result = deletionResultSchema.safeParse({
    entry_id: entry?.id, container_id: entry?.container_id, contributor_id: entry?.contributor_id,
    proofs_digest: projected?.proofs_digest, deleted: true,
    effects: { ledger_entries_deleted: 1, proof_records_deleted: projected?.proofs.length },
  });
  if (!projected || !result.success || entry.workspace_id !== context.workspace.id
      || normalizeSelfLedgerAmount(entry.base_amount) !== parsed.before.base_amount
      || !deletionResultMatches(parsed, result.data)) {
    throw new AppError('The ledger deletion result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'ledger_entry', targetId: proposal.parameters.entry_id });
const getStatusTarget = (proposal) => ({
  container_id: proposal.parameters.container_id, entry_id: proposal.parameters.entry_id,
});

module.exports = { definitions, deleteLedgerEntryDefinition, getDefinition, selectLedgerDeletion,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
