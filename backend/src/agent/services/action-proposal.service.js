const { ValidationError, AppError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { actions, byName } = require('../actions');
const { actionContextSchema, actionProposalSchema, actionResultSchema } = require('../validators/action.validator');

// Bearer values (a public link) are returned once, to the approving admin only.
const ONE_TIME_REPLY = Symbol.for('kith.agent.one_time_reply');

const definitions = Object.freeze(actions.map((action) => Object.freeze({
  name: action.name, tier: action.tier ?? 3, minRole: 'admin', description: action.description, parameterSchema: action.args,
})));
const getDefinition = (name) => definitions.find((definition) => definition.name === name);

const caller = (context) => ({ workspaceId: context.workspace.id, callerId: context.member.id, userId: context.userId });
const stale = () => new AppError('This changed since it was reviewed. Please request a new proposal.', 409, 'AGENT_PROPOSAL_STALE');

/** Read the target fresh. The same shape is compared again before anything is written. */
async function selectAction({ context, tool, ids = {} }) {
  assertAgentContext(context, 'admin');
  const action = byName.get(tool);
  if (!action) throw new ValidationError('Unknown action');
  const service = action.service();
  await require('../../services/reviewed/shared').assertAdmin(caller(context));
  const view = await service.load({ ...caller(context), ids });
  return actionContextSchema.parse({ workspace_id: context.workspace.id, actor_member_id: context.member.id,
    member_role: 'admin', tool, ids, view });
}

const actorMatches = (context, before) => before.workspace_id === context.workspace.id
  && before.actor_member_id === context.member.id;

async function assertUnchanged(context, before) {
  if (!actorMatches(context, before)) throw stale();
  let current;
  try { current = await selectAction({ context, tool: before.tool, ids: before.ids }); } catch (err) {
    if (['NOT_FOUND', 'BUSINESS_RULE_VIOLATION', 'CONFLICT'].includes(err.code)) throw stale();
    throw err;
  }
  if (JSON.stringify(current.view) !== JSON.stringify(before.view)) throw stale();
}

async function createProposalDraft({ context, tool, selection, args, id, expiresAt }) {
  assertAgentContext(context, 'admin');
  const action = byName.get(tool);
  const parsedArgs = action?.args.safeParse(args);
  if (!parsedArgs?.success) throw new ValidationError('Invalid action details');
  // Actions without a target (nothing to pick) read their own context here.
  const before = selection === undefined && !action.ids ? await selectAction({ context, tool })
    : actionContextSchema.safeParse(selection).data;
  if (!before || before.tool !== tool || !actorMatches(context, before)) {
    throw new ValidationError('An explicitly selected target is required');
  }
  const plan = action.plan(before.view, parsedArgs.data);
  const tier = action.tier ?? 3;
  const proposal = actionProposalSchema.parse({ id, tool, tier, summary: plan.summary,
    ...(tier === 4 ? { secondary_confirmation: { method: 'typed', phrase: 'confirm' } } : {}),
    parameters: plan.parameters, before, after: plan.after, expires_at: expiresAt });
  // Leave room for audit IDs and the result inside the stored record limit.
  if (Buffer.byteLength(JSON.stringify(proposal), 'utf8') > 14 * 1024) {
    throw new ValidationError('This change is too large for an approval card.');
  }
  return proposal;
}

async function revalidateProposal({ context, proposal }) {
  assertAgentContext(context, 'admin');
  await assertUnchanged(context, actionProposalSchema.parse(proposal).before);
}

async function applyProposal({ context, proposal, actorCtx }) {
  assertAgentContext(context, 'admin');
  const parsed = actionProposalSchema.parse(proposal);
  if (!actorMatches(context, parsed.before)) throw stale();
  const action = byName.get(parsed.tool);
  const outcome = await action.service().apply({ ...caller(context), ids: parsed.before.ids, view: parsed.before.view,
    parameters: parsed.parameters, proposalId: parsed.id,
    actorCtx: { workspaceId: context.workspace.id, actorUserId: context.userId, actorMemberId: context.member.id,
      ipAddress: actorCtx?.ipAddress ?? null, userAgent: actorCtx?.userAgent ?? null } });
  const { oneTime, ...fields } = outcome ?? {};
  const result = actionResultSchema.safeParse({ action: parsed.tool, ...fields });
  if (!result.success) {
    throw new AppError('The action result could not be verified.', 503, 'AGENT_PROPOSAL_INDETERMINATE');
  }
  // Non-enumerable: never stored, replayed or shown to the model.
  if (oneTime) Object.defineProperty(result.data, ONE_TIME_REPLY, { value: oneTime });
  return result.data;
}

/** The result of an action whose service can prove it finished, or null. */
async function reconcileProposal({ context, proposal }) {
  const parsed = actionProposalSchema.parse(proposal);
  const service = byName.get(parsed.tool).service();
  if (!service.reconcile || !actorMatches(context, parsed.before)) return null;
  const outcome = await service.reconcile({ ...caller(context), ids: parsed.before.ids, view: parsed.before.view,
    proposalId: parsed.id });
  return outcome ? actionResultSchema.parse({ action: parsed.tool, ...outcome }) : null;
}

const targetId = (proposal) => Object.values(proposal.before.ids).at(-1) ?? proposal.before.workspace_id;
const getAuditTarget = (proposal) => ({ targetType: byName.get(proposal.tool).targetType, targetId: targetId(proposal) });
const getStatusTarget = (proposal) => ({ target_id: targetId(proposal) });

module.exports = { definitions, getDefinition, selectAction, createProposalDraft, revalidateProposal, applyProposal, reconcileProposal,
  getAuditTarget, getStatusTarget };
