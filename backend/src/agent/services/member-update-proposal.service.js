const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, memberUpdateTargetSchema, memberUpdateContextSchema, memberUpdateArgumentsSchema,
  memberUpdateResultSchema, memberUpdateParametersFromArgs, memberUpdateAfter, memberUpdateResultMatches,
  MEMBER_UPDATE_SUMMARY, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const updateMemberDefinition = Object.freeze({
  name: 'update_member', tier: 3, minRole: 'admin',
  description: 'Propose changing profile details of the one active workspace member explicitly selected for this message. Supply only the fields the admin asked to change and never repeat unchanged values. Editable: display_name (2–80 characters), relationship_to_head, relationship_category (blood, marriage, in_law, friend or other), date_of_birth (an explicit valid YYYY-MM-DD date; never infer it from an age or a relative date) and admin_notes. Text fields and date_of_birth can be cleared with null. Role, admin status, active status, proxy status, proxy manager, account links, email and invitations are unavailable and are never changed by this tool. The approval card shows each current and new value and binds the exact reviewed version; if the member changes before execution the proposal becomes stale. Clarify a missing or ambiguous value rather than guessing. The tool creates an approval card only; it never changes anything until the separate approval endpoint is used. Other selections, history, search candidates and IDs in prose cannot choose a target.',
  parameterSchema: memberUpdateArgumentsSchema,
});
const definitions = Object.freeze([updateMemberDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can update this member');
  }
}
async function readSelection({ context, memberId }) {
  assertAgentContext(context, 'admin');
  const target = memberUpdateTargetSchema.safeParse({ member_id: memberId });
  if (!target.success) throw new ValidationError('Invalid member update selection');
  const members = require('../../services/member.service');
  const selected = memberUpdateContextSchema.safeParse(await members.getMemberUpdateContext({
    workspaceId: context.workspace.id, memberId: target.data.member_id, callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.member.member_id !== target.data.member_id) {
    throw new AppError('Member update information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectMemberUpdate({ context, memberId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, memberId });
  return Object.freeze({ ...selected, member: Object.freeze(selected.member) });
}
function parseUpdate(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== updateMemberDefinition.name) throw new ValidationError('Invalid member update proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = memberUpdateContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, memberId: expected.member.member_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Member eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The member changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
}
function assertRecordFits(proposal) {
  const record = proposalRecordSchema.parse({
    version: 1, scope: '0'.repeat(64), proposal, state: 'executed', turnId: proposal.id,
    auditIds: Object.fromEntries(['proposed', 'approved', 'executed', 'rejected', 'failed']
      .map((stage) => [stage, proposal.id])),
    result: { ...proposal.after, updated_at: '9999-12-31T23:59:59.999999999+00:00' },
  });
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > PROPOSAL_LIMITS.recordBytes) {
    throw new ValidationError('These member changes are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = memberUpdateContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !memberUpdateArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected active member and at least one valid change are required');
  }
  assertSelection(context, selected.data);
  const parameters = memberUpdateParametersFromArgs(selected.data, args);
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 3, summary: MEMBER_UPDATE_SUMMARY, parameters,
    before: selected.data, after: memberUpdateAfter(selected.data, parameters), expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await revalidateSelection({ context, selection: parseUpdate(proposal).before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseUpdate(proposal);
  assertSelection(context, parsed.before);
  const members = require('../../services/member.service');
  const result = memberUpdateResultSchema.safeParse(await members.updateReviewedMember({
    workspaceId: context.workspace.id, memberId: parsed.parameters.member_id, expected: parsed.before,
    changes: parsed.after.changes, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !memberUpdateResultMatches(parsed, result.data)) {
    throw new AppError('The member update result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'workspace_member', targetId: proposal.parameters.member_id });
const getStatusTarget = (proposal) => ({ member_id: proposal.parameters.member_id });

module.exports = { definitions, updateMemberDefinition, getDefinition, selectMemberUpdate,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
