const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { normalizeSelfLedgerAmount } = require('../../validators/ledger.validator');
const { findRow } = require('./outcome-evidence');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const { assertNoRecentDuplicate } = require('./ledger-duplicate.service');
const {
  PROPOSAL_LIMITS, onBehalfTargetSchema, onBehalfArgumentsSchema, onBehalfContextSchema,
  onBehalfResultSchema, onBehalfContextMatches, onBehalfParametersFromArgs, onBehalfPlan, onBehalfResultMatches,
  RECORD_FOR_MEMBER_SUMMARY, SECONDARY_CONFIRMATION, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const recordContributionForMemberDefinition = Object.freeze({
  name: 'record_contribution_for_member', tier: 4, minRole: 'admin',
  description: 'Propose recording a contribution on behalf of the ONE other member explicitly selected for this message (a container plus a contributor). Admin only, and never for the admin themselves: your own contribution uses the normal self contribution tool. Supply the amount (a plain positive decimal, at most two decimal places), the currency (it must be the workspace base currency; never convert) and optionally a payment method (cash, bank_transfer, mobile_money, other) and a note; clarify a missing or ambiguous amount. Recorded by an admin the entry is CONFIRMED IMMEDIATELY, not left pending for review, and the card says so. For a proxy member only that proxy\'s manager may record, and a proxy action record is written as well. The container must be an active event with money tracking enabled and the member an active participant with money tracking enabled. Crypto, foreign currency, cycles, expenses and force overrides are unavailable. The full Tier 4 card binds the reviewed container, member, exact amount and the authenticated admin. Separate approval requires a distinct authenticated typed confirm request before execution; chat text never approves or confirms. Other selections, history, search candidates and IDs in prose cannot choose the member or container.',
  parameterSchema: onBehalfArgumentsSchema,
});
const definitions = Object.freeze([recordContributionForMemberDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role || !onBehalfContextMatches(selection)) {
    throw new ForbiddenError('Recording for a member must use the authenticated admin and reviewed member');
  }
}
async function readSelection({ context, containerId, contributorId }) {
  assertAgentContext(context, 'admin');
  const target = onBehalfTargetSchema.safeParse({ container_id: containerId, contributor_id: contributorId });
  if (!target.success) throw new ValidationError('Invalid contribution selection');
  const ledger = require('../../services/ledger.service');
  const selected = onBehalfContextSchema.safeParse(await ledger.getOnBehalfContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id, contributorId: target.data.contributor_id,
    callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container_id !== target.data.container_id
      || selected.data.contributor_id !== target.data.contributor_id) {
    throw new AppError('Contribution information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectOnBehalf({ context, containerId, contributorId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  return Object.freeze(await readSelection({ context, containerId, contributorId }));
}
function parseOnBehalf(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== recordContributionForMemberDefinition.name) throw new ValidationError('Invalid contribution proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = onBehalfContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container_id, contributorId: expected.contributor_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed member or container changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999Z';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id, conversationId: proposal.id,
    secondaryConfirmation: { token: proposal.id, confirmedAt: maxTimestamp },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed'].map((stage) => [stage, proposal.id])),
    result: { ...proposal.after, entry_id: proposal.id, recorded_at: maxTimestamp, confirmed_at: maxTimestamp },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('Contribution details are too large for an approval card. Please shorten the note.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = onBehalfContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !onBehalfArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected member and container, an amount and the base currency are required');
  }
  assertSelection(context, selected.data);
  let parameters;
  try { parameters = onBehalfParametersFromArgs(selected.data, args); } catch {
    throw new ValidationError('Only a positive amount in the workspace base currency can be recorded');
  }
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  await assertNoRecentDuplicate({
    containerId: parameters.container_id, contributorId: parameters.contributor_id, amount: parameters.amount, own: false,
  });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: RECORD_FOR_MEMBER_SUMMARY, parameters,
    before: selected.data, after: onBehalfPlan(selected.data, parameters), secondary_confirmation: SECONDARY_CONFIRMATION,
    expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseOnBehalf(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseOnBehalf(proposal);
  assertSelection(context, parsed.before);
  const ledger = require('../../services/ledger.service');
  const raw = await ledger.createReviewedOnBehalfEntry({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, entryId: parsed.id,
    actorMemberId: context.member.id, data: parsed.parameters,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
    reviewedOnBehalf: { userId: context.userId, expected: parsed.before },
  });
  return verifiedResult(context, parsed, raw?.entry);
}

function verifiedResult(context, parsed, entry) {
  const result = onBehalfResultSchema.safeParse({
    container_id: entry?.container_id, contributor_id: entry?.contributor_id, entry_type: entry?.entry_type,
    original_amount: normalizeSelfLedgerAmount(entry?.original_amount), original_currency: entry?.original_currency,
    base_amount: normalizeSelfLedgerAmount(entry?.base_amount), payment_method: entry?.payment_method, note: entry?.note,
    cycle_id: entry?.cycle_id, is_crypto: entry?.is_crypto, status: entry?.status, recorded_by: entry?.recorded_by,
    confirmed_by: entry?.confirmed_by, proxy_action_recorded: parsed.before.contributor_is_proxy,
    entry_id: entry?.id, recorded_at: entry?.recorded_at, confirmed_at: entry?.confirmed_at,
  });
  if (!result.success || entry.workspace_id !== context.workspace.id || entry.id !== parsed.id
      || entry.idempotency_key !== `agent:${parsed.id}` || !onBehalfResultMatches(parsed, result.data)) {
    throw new AppError('The contribution result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}

/** The result of a card whose contribution is already stored, or null. */
async function reconcileProposal({ context, proposal }) {
  const parsed = parseOnBehalf(proposal);
  const entry = await findRow('ledger_entries', { workspace_id: context.workspace.id, id: parsed.id });
  return entry ? verifiedResult(context, parsed, entry) : null;
}

const getAuditTarget = (proposal, context, result) => ({ targetType: 'ledger_entry', targetId: result ? result.entry_id : proposal.id });
const getStatusTarget = (proposal) => ({ container_id: proposal.parameters.container_id, contributor_id: proposal.parameters.contributor_id });

module.exports = { definitions, recordContributionForMemberDefinition, getDefinition, selectOnBehalf,
  createProposalDraft, revalidateProposal, applyProposal, reconcileProposal, getAuditTarget, getStatusTarget };
