const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, inviteCreationTargetSchema, inviteCreationArgumentsSchema, inviteCreationContextSchema,
  inviteCreationResultSchema, inviteCreationPlan, inviteCreationResultMatches, CREATE_INVITE_SUMMARY,
  proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

// Non-enumerable, symbol-keyed: never serialized into the stored record, receipts, history or audits.
const ONE_TIME_REPLY = Symbol.for('kith.agent.one_time_reply');

const createInviteDefinition = Object.freeze({
  name: 'create_invite', tier: 3, minRole: 'admin',
  description: 'Propose creating ONE new workspace invite link, only when the user explicitly asks to create an invite and the current selection offers it. Admin only. Takes no arguments. The link is valid for 7 days. You never see, receive or can repeat the link: it is shown to the user once, in the response to their approval, and cannot be shown again; never ask for it, guess it or claim to know it. If the user loses it they must revoke that invite and create another. Approval requires an authenticated approve request; chat text never approves. Revoking invites uses a separate tool.',
  parameterSchema: inviteCreationArgumentsSchema,
});
const definitions = Object.freeze([createInviteDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Invite creation must use the authenticated admin');
  }
}
async function readSelection({ context }) {
  assertAgentContext(context, 'admin');
  const invites = require('../../services/invite.service');
  const selected = inviteCreationContextSchema.safeParse(await invites.getInviteCreationContext({
    workspaceId: context.workspace.id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success) throw new AppError('Invite information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectInviteCreation({ context, target = {} }) {
  assertAgentContext(context, 'admin');
  if (!inviteCreationTargetSchema.safeParse(target).success) throw new ValidationError('Invalid invite selection');
  await assertCurrentActor(context);
  return Object.freeze(await readSelection({ context }));
}
function parseCreation(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== createInviteDefinition.name) throw new ValidationError('Invalid invite proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = inviteCreationContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try { current = await readSelection({ context }); } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Admin eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The request changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    auditIds: Object.fromEntries(['proposed', 'approved', 'executed', 'rejected', 'failed'].map((stage) => [stage, proposal.id])),
    result: { ...proposal.after, invite_id: proposal.id, expires_at: '9999-12-31T23:59:59.999999999Z' },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('Invite details are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = inviteCreationContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !inviteCreationArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicit invite request is required');
  }
  assertSelection(context, selected.data);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 3, summary: CREATE_INVITE_SUMMARY, parameters: {},
    before: selected.data, after: inviteCreationPlan(selected.data), expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseCreation(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseCreation(proposal);
  assertSelection(context, parsed.before);
  const invites = require('../../services/invite.service');
  const raw = await invites.createReviewedInvite({
    workspaceId: context.workspace.id, inviteId: parsed.id, actorMemberId: context.member.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
    reviewedCreation: { userId: context.userId, expected: parsed.before },
  });
  const invite = raw?.invite;
  // The stored result carries identifiers and the expiry only; the link is never part of it.
  const result = inviteCreationResultSchema.safeParse({ ...parsed.after, invite_id: invite?.id, expires_at: invite?.expires_at });
  if (!result.success || invite.workspace_id !== context.workspace.id || invite.id !== parsed.id
      || !inviteCreationResultMatches(parsed, result.data)) {
    throw new AppError('The invite result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  if (raw.invite_url && !raw.idempotent) {
    Object.defineProperty(result.data, ONE_TIME_REPLY, {
      value: { invite_url: raw.invite_url, expires_at: invite.expires_at, shown_once: true },
      enumerable: false, configurable: false, writable: false,
    });
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'invite_link', targetId: proposal.id });
const getStatusTarget = (proposal) => ({ invite_id: proposal.id });

module.exports = { definitions, createInviteDefinition, getDefinition, selectInviteCreation,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
