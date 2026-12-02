const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { projectEntryProofs } = require('../../validators/ledger.validator');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, proofDeletionTargetSchema, proofDeletionArgumentsSchema, proofDeletionContextSchema,
  proofDeletionResultSchema, proofDeletionContextMatches, proofDeletionParametersFromSelection, proofDeletionPlan,
  proofDeletionResultMatches, DELETE_PROOF_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const deleteProofDefinition = Object.freeze({
  name: 'delete_proof', tier: 4, minRole: 'member',
  description: 'Propose removing the ONE attached proof record explicitly selected for this message (an entry plus a proof position). Takes no arguments: the target comes only from the current selection. This removes only the proof record from the contribution; the stored file is not deleted and the contribution\'s amount, status and other details do not change. It never uploads, replaces or finalizes a proof. A member may remove proofs only from their own pending or proof-uploaded contribution; an admin may also remove a proof from a confirmed contribution. Disputed and resolved contributions are never changed. The contribution must be a non-crypto, base-currency contribution in an active money-enabled container. The full Tier 4 card shows the exact proof (name, size, type, uploader and time, never a file path) and how many proofs remain. Removing the last proof does not change the entry status. Separate approval requires a distinct authenticated typed confirm request before execution; chat text never approves or confirms. Other selections, history, search candidates and IDs or positions in prose cannot choose a target. Never claim a removed proof can be restored.',
  parameterSchema: proofDeletionArgumentsSchema,
});
const definitions = Object.freeze([deleteProofDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context);
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role || !proofDeletionContextMatches(selection)) {
    throw new ForbiddenError('Proof removal must use the authenticated member and reviewed proof');
  }
}
async function readSelection({ context, containerId, entryId, proofIndex }) {
  assertAgentContext(context);
  const target = proofDeletionTargetSchema.safeParse({ container_id: containerId, entry_id: entryId, proof_index: proofIndex });
  if (!target.success) throw new ValidationError('Invalid proof removal selection');
  const ledger = require('../../services/ledger.service');
  const selected = proofDeletionContextSchema.safeParse(await ledger.getProofDeletionContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, entryId: target.data.entry_id,
    proofIndex: target.data.proof_index, callerId: context.member.id, userId: context.userId,
    isAdmin: context.member.role === 'admin',
  }));
  if (!selected.success || selected.data.container_id !== target.data.container_id
      || selected.data.entry_id !== target.data.entry_id || selected.data.proof_index !== target.data.proof_index) {
    throw new AppError('Proof information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectLedgerProof({ context, containerId, entryId, proofIndex }) {
  assertAgentContext(context);
  await assertCurrentActor(context);
  return Object.freeze(await readSelection({ context, containerId, entryId, proofIndex }));
}
function parseProofDeletion(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== deleteProofDefinition.name) throw new ValidationError('Invalid proof removal proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context);
  const expected = proofDeletionContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id, entryId: expected.entry_id,
      proofIndex: expected.proof_index });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Proof removal eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed proof or entry changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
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
    throw new ValidationError('Proof details are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context);
  const selected = proofDeletionContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !proofDeletionArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected proof is required');
  }
  assertSelection(context, selected.data);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: DELETE_PROOF_SUMMARY,
    parameters: proofDeletionParametersFromSelection(selected.data), before: selected.data,
    after: proofDeletionPlan(selected.data), secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context);
  await revalidateSelection({ context, selection: parseProofDeletion(proposal).before });
}
async function applyProposal({ context, proposal }) {
  assertAgentContext(context);
  const parsed = parseProofDeletion(proposal);
  assertSelection(context, parsed.before);
  const ledger = require('../../services/ledger.service');
  const raw = await ledger.deleteReviewedProof({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, entryId: parsed.parameters.entry_id,
    actorMemberId: context.member.id,
    reviewedProofDeletion: { userId: context.userId, isAdmin: context.member.role === 'admin', expected: parsed.before },
  });
  const entry = raw?.entry;
  // Stored paths are projected away; the result reports only the reviewed proof and remaining counts.
  const projected = projectEntryProofs(entry?.proofs);
  const result = proofDeletionResultSchema.safeParse({
    entry_id: entry?.id, container_id: entry?.container_id, contributor_id: entry?.contributor_id, status: entry?.status,
    removed_proof_index: parsed.before.proof_index, removed_proof: parsed.before.proof,
    proofs_before_digest: parsed.before.proofs_digest, proofs_remaining: projected?.proofs.length,
    proofs_remaining_digest: projected?.proofs_digest, entry_status_unchanged: true,
  });
  if (!projected || !result.success || entry.workspace_id !== context.workspace.id
      || !proofDeletionResultMatches(parsed, result.data)) {
    throw new AppError('The proof removal result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'ledger_entry', targetId: proposal.parameters.entry_id });
const getStatusTarget = (proposal) => ({
  container_id: proposal.parameters.container_id, entry_id: proposal.parameters.entry_id,
  proof_index: proposal.parameters.proof_index,
});

module.exports = { definitions, deleteProofDefinition, getDefinition, selectLedgerProof,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
