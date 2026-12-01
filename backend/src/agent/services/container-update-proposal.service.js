const { AppError, ForbiddenError, ValidationError } = require('../../utils/errors');
const { recurrenceEndIsInPast } = require('../../validators/container-update.validator');
const { assertAgentContext } = require('./context.service');
const { assertCurrentActor } = require('./proposal-actor.service');
const {
  PROPOSAL_LIMITS, containerUpdateTargetSchema, containerUpdateContextSchema, containerUpdateArgumentsSchema,
  containerUpdateResultSchema, containerUpdateParametersFromArgs, containerUpdateAfter, containerUpdateResultMatches,
  CONTAINER_UPDATE_SUMMARY, proposalSchema, proposalRecordSchema,
} = require('../validators/proposal.validator');

const updateContainerDefinition = Object.freeze({
  name: 'update_container', tier: 3, minRole: 'admin',
  description: 'Propose changing settings on the active container explicitly selected for this message. Supply only the fields the admin asked to change and never repeat unchanged values. Editable: name (2–100 characters), subtitle, description, event_date, event_type and event_type_category (events only), recurrence_end and carry_forward_unpaid (recurring pools only), budget_target (workspace base currency only; null clears the budget; money tracking must be on), public_show_names, and enable_money or enable_tasks set to true. Tracking can never be turned off, and cover photos, public links, currency, status, archiving, completing and deleting are unavailable. The approval card shows each current and new value and binds the exact reviewed version; if the container changes before execution the proposal becomes stale. Clarify a missing or ambiguous value rather than guessing. The tool creates an approval card only; it never changes anything until the separate approval endpoint is used. Other selections, history, search candidates and IDs in prose cannot choose a target.',
  parameterSchema: containerUpdateArgumentsSchema,
});
const definitions = Object.freeze([updateContainerDefinition]);
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

function assertSelection(context, selection) {
  assertAgentContext(context, 'admin');
  if (selection.workspace_id !== context.workspace.id || selection.actor_member_id !== context.member.id
      || selection.member_role !== context.member.role) {
    throw new ForbiddenError('Only the current workspace admin can update this container');
  }
}
async function readSelection({ context, containerId }) {
  assertAgentContext(context, 'admin');
  const target = containerUpdateTargetSchema.safeParse({ container_id: containerId });
  if (!target.success) throw new ValidationError('Invalid container update selection');
  const containers = require('../../services/container.service');
  const selected = containerUpdateContextSchema.safeParse(await containers.getContainerUpdateContext({
    workspaceId: context.workspace.id, containerId: target.data.container_id,
    callerId: context.member.id, userId: context.userId,
  }));
  if (!selected.success || selected.data.container.container_id !== target.data.container_id) {
    throw new AppError('Container update information is unavailable.', 503, 'AGENT_SELECTION_UNAVAILABLE');
  }
  assertSelection(context, selected.data);
  return selected.data;
}
async function selectContainerUpdate({ context, containerId }) {
  assertAgentContext(context, 'admin');
  await assertCurrentActor(context);
  const selected = await readSelection({ context, containerId });
  return Object.freeze({ ...selected, container: Object.freeze(selected.container) });
}
function parseUpdate(proposal) {
  const parsed = proposalSchema.parse(proposal);
  if (parsed.tool !== updateContainerDefinition.name) throw new ValidationError('Invalid container update proposal');
  return parsed;
}
async function revalidateSelection({ context, selection }) {
  assertAgentContext(context, 'admin');
  const expected = containerUpdateContextSchema.parse(selection);
  assertSelection(context, expected);
  let current;
  try {
    current = await readSelection({ context, containerId: expected.container.container_id });
  } catch (err) {
    if (!['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw err;
    throw new AppError('Container eligibility changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new AppError('The container changed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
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
    throw new ValidationError('These container changes are too large for an approval card.');
  }
}
async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const selected = containerUpdateContextSchema.safeParse(selection);
  if (!getDefinition(tool) || !selected.success || !containerUpdateArgumentsSchema.safeParse(args).success) {
    throw new ValidationError('An explicitly selected active container and at least one valid change are required');
  }
  assertSelection(context, selected.data);
  const parameters = containerUpdateParametersFromArgs(selected.data, args);
  // Ending a pool in the past would silently stop cycle generation. This is clock-dependent,
  // so it lives here and in the service, never in the schemas that re-parse stored records.
  if (recurrenceEndIsInPast(parameters.recurrence_end ?? null)) {
    throw new ValidationError('recurrence_end cannot be in the past');
  }
  await assertCurrentActor(context);
  await revalidateSelection({ context, selection: selected.data });
  const proposal = proposalSchema.parse({ id, tool, tier: 3, summary: CONTAINER_UPDATE_SUMMARY, parameters,
    before: selected.data, after: containerUpdateAfter(selected.data, parameters), expires_at: expiresAt });
  assertRecordFits(proposal);
  return proposal;
}
async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  const parsed = parseUpdate(proposal);
  if (recurrenceEndIsInPast(parsed.after.changes.recurrence_end ?? null)) {
    throw new AppError('The pool end date is now in the past. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');
  }
  await revalidateSelection({ context, selection: parsed.before });
}
async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = parseUpdate(proposal);
  assertSelection(context, parsed.before);
  const containers = require('../../services/container.service');
  const result = containerUpdateResultSchema.safeParse(await containers.updateReviewedContainer({
    workspaceId: context.workspace.id, containerId: parsed.parameters.container_id, expected: parsed.before,
    changes: parsed.after.changes, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null },
  }));
  if (!result.success || !containerUpdateResultMatches(parsed, result.data)) {
    throw new AppError('The container update result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  return result.data;
}
const getAuditTarget = (proposal) => ({ targetType: 'container', targetId: proposal.parameters.container_id });
const getStatusTarget = (proposal) => ({ container_id: proposal.parameters.container_id });

module.exports = { definitions, updateContainerDefinition, getDefinition, selectContainerUpdate,
  createProposalDraft, revalidateProposal, applyProposal, getAuditTarget, getStatusTarget };
