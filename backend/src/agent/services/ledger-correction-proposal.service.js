const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { normalizeSelfLedgerAmount } = require('../../validators/ledger.validator');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, correctionTargetSchema, correctionDataSchema, correctionContextSchema,
  correctionStateSchema, correctionContextMatches, correctionParametersFromArgs, correctionPlan,
  correctionResultMatches, CORRECTION_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const addCorrectionDefinition = Object.freeze({
  name: 'add_correction', tier: 4, minRole: 'admin',
  description: 'Propose adding ONE additional positive, confirmed correction entry linked to the confirmed contribution explicitly selected for this message. Admin only. Supply only the positive amount (a plain decimal, at most two decimal places, in the workspace base currency) and a note of 10–500 characters; clarify a missing or ambiguous amount or note. This does not replace or edit the original contribution, is not a negative adjustment and is not a reversal: it adds a new confirmed record beside the unchanged original. The source must be a confirmed, non-crypto, base-currency contribution without a cycle or correction link, in an active money-enabled event, from an active non-proxy money-enabled participant. The full Tier 4 card binds the reviewed source, the exact amount and note and the authenticated admin. Separate approval requires a distinct authenticated typed confirm request before execution; chat text never approves or confirms. Other selections, history, search candidates and IDs in prose cannot choose a target. Never compute or state resulting totals; use summary tools. Corrections of corrections, expenses, recurring cycles, foreign currency, proxies, reversals, negative or signed adjustments and bulk corrections are unavailable.',
  parameterSchema: correctionDataSchema,
});
const definitions = Object.freeze([addCorrectionDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role || !correctionContextMatches(selection)) {
    throw new ForbiddenError('Ledger corrections must use the authenticated admin and reviewed contribution');
  }
}
async function readSelection({ context, containerId, entryId }) {
  assertAgentContext(context, 'admin');
  const target = correctionTargetSchema.safeParse({ container_id: containerId, entry_id: entryId });
  if (!target.success) throw new ValidationError('Invalid ledger correction selection');
  const ledger = require('../../services/ledger.service');
  const selected = correctionContextSchema.safeParse(await ledger.getCorrectionContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, entryId: target.data.entry_id,
    callerId: context.member.id, userId: context.userId, isAdmin: true,
  }));
  if (!selected.success || selected.data.container_id !== target.data.container_id
      || selected.data.entry_id !== target.data.entry_id) {
    throw new AppError('Correction information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectCorrection({ context, containerId, entryId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  return Object.freeze(await readSelection({ context, containerId, entryId }));
}
function parseCorrection(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== addCorrectionDefinition.name) throw new ValidationError('Invalid ledger correction proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = correctionContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id, entryId: expected.entry_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Correction eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed contribution or context changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999Z';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    conversationId: proposal.id, secondaryConfirmation: { token: proposal.id, confirmedAt: maxTimestamp },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { ...proposal.after, entry_id: proposal.id, recorded_at: maxTimestamp, confirmed_at: maxTimestamp },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('Correction details are too large for an approval card. Please shorten the note.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = correctionContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !correctionDataSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected confirmed contribution, a positive amount and a note are required');
  }
  assertSelection(context, selected.data);
  const parameters = correctionParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: CORRECTION_SUMMARY, parameters,
    before: selected.data, after: correctionPlan(selected.data, parameters),
    secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseCorrection(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseCorrection(proposal);
  assertSelection(context, parsed.before);
  const idempotencyKey = `agent:${parsed.id}`;
  const ledger = require('../../services/ledger.service');
  const raw = await ledger.addReviewedCorrection({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id,
    entryId: parsed.parameters.source_entry_id,
    data: { amount: parsed.parameters.amount, note: parsed.parameters.note },
    actorMemberId: context.member.id, idempotencyKey,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
    reviewedCorrection: { userId: context.userId, isAdmin: true, expected: parsed.before },
  });
  const entry = raw?.entry;
  const result = correctionStateSchema.safeParse({
    entry_type: entry?.entry_type, corrects_entry_id: entry?.corrects_entry_id, container_id: entry?.container_id,
    contributor_id: entry?.contributor_id, original_amount: normalizeSelfLedgerAmount(entry?.original_amount),
    original_currency: entry?.original_currency, base_amount: normalizeSelfLedgerAmount(entry?.base_amount),
    note: entry?.note, payment_method: entry?.payment_method, cycle_id: entry?.cycle_id, is_crypto: entry?.is_crypto,
    status: entry?.status, recorded_by: entry?.recorded_by, confirmed_by: entry?.confirmed_by,
    entry_id: entry?.id, recorded_at: entry?.recorded_at, confirmed_at: entry?.confirmed_at,
  });
  if (!result.success || entry.workspace_id !== context.workspace.id || entry.idempotency_key !== idempotencyKey
      || !correctionResultMatches(parsed, result.data)) {
    throw new AppError('The ledger correction result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal, context, result) => ({
  targetType: 'ledger_entry', targetId: result ? result.entry_id : proposal.parameters.source_entry_id,
});
const getStatusTarget = (proposal) => ({
  container_id: proposal.parameters.container_id, source_entry_id: proposal.parameters.source_entry_id,
});

module.exports = { definitions, addCorrectionDefinition, getDefinition, selectCorrection,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
