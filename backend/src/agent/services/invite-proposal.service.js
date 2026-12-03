const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, inviteTargetSchema, inviteRevocationArgumentsSchema, inviteRevocationContextSchema,
  inviteRevocationResultSchema, inviteRevocationContextMatches, inviteRevocationParametersFromSelection,
  inviteRevocationPlan, inviteRevocationResultMatches, REVOKE_INVITE_SUMMARY, SECONDARY_CONFIRMATION,
  proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const revokeInviteDefinition = Object.freeze({
  name: 'revoke_invite', tier: 4, minRole: 'admin',
  description: 'Propose revoking the ONE unused invite link explicitly selected for this message. Admin only. Takes no arguments: the target comes only from the current selection, never from IDs in prose, searches or history. Revoking permanently removes the link so it can no longer be used to join the workspace; it does not affect anyone who already joined, and a used invite (which records who joined) can never be revoked here. The invite link itself and its token are never shown, stored or returned by this tool. The full Tier 4 card shows who created the invite, when, when it expires and whether it is still available. Separate approval requires a distinct authenticated typed confirm request before execution; chat text never approves or confirms. Creating invites is not available here.',
  parameterSchema: inviteRevocationArgumentsSchema,
});
const definitions = Object.freeze([revokeInviteDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role || !inviteRevocationContextMatches(selection)) {
    throw new ForbiddenError('Invite revocation must use the authenticated admin and reviewed invite');
  }
}
async function readSelection({ context, inviteId }) {
  assertAgentContext(context, 'admin');
  const target = inviteTargetSchema.safeParse({ invite_id: inviteId });
  if (!target.success) throw new ValidationError('Invalid invite selection');
  const invites = require('../../services/invite.service');
  const selected = inviteRevocationContextSchema.safeParse(await invites.getInviteRevocationContext({
    workspaceId: context.workspace.id, inviteId: target.data.invite_id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.invite_id !== target.data.invite_id) {
    throw new AppError('Invite information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectInviteRevocation({ context, inviteId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  return Object.freeze(await readSelection({ context, inviteId }));
}
function parseRevocation(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== revokeInviteDefinition.name) throw new ValidationError('Invalid invite revocation proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = inviteRevocationContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, inviteId: expected.invite_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Invite eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The reviewed invite changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const maxTimestamp = '9999-12-31T23:59:59.999999999Z';
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id, conversationId: proposal.id,
    secondaryConfirmation: { token: proposal.id, confirmedAt: maxTimestamp },
    auditIds: Object.fromEntries(['proposed', 'approved', 'confirmed', 'executed', 'rejected', 'failed'].map((stage) => [stage, proposal.id])),
    result: proposal.after,
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('Invite details are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = inviteRevocationContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !inviteRevocationArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected unused invite is required');
  }
  assertSelection(context, selected.data);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 4, summary: REVOKE_INVITE_SUMMARY,
    parameters: inviteRevocationParametersFromSelection(selected.data), before: selected.data,
    after: inviteRevocationPlan(selected.data), secondary_confirmation: SECONDARY_CONFIRMATION, expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseRevocation(proposal).before });
}
async function applyProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  const parsed = parseRevocation(proposal);
  assertSelection(context, parsed.before);
  const invites = require('../../services/invite.service');
  const raw = await invites.revokeReviewedInvite({
    workspaceId: context.workspace.id, inviteId: parsed.parameters.invite_id, actorMemberId: context.member.id,
    reviewedRevocation: { userId: context.userId, expected: parsed.before },
  });
  const invite = raw?.invite;
  // Only the verified identifiers are reported; the token is never read or returned.
  const result = inviteRevocationResultSchema.safeParse({
    invite_id: invite?.id, workspace_id: invite?.workspace_id, created_by: invite?.created_by,
    status_before: parsed.before.status, revoked: true,
  });
  if (!result.success || invite.workspace_id !== context.workspace.id || !inviteRevocationResultMatches(parsed, result.data)) {
    throw new AppError('The invite revocation result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'invite_link', targetId: proposal.parameters.invite_id });
const getStatusTarget = (proposal) => ({ invite_id: proposal.parameters.invite_id });

module.exports = { definitions, revokeInviteDefinition, getDefinition, selectInviteRevocation,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
