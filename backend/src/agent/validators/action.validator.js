const { z } = require('zod');
const { byName, ACTION_NAMES } = require('../actions');

const uuid = z.string().uuid();
const toolName = z.string().refine((value) => byName.has(value), 'Unknown action');
const view = z.record(z.unknown());

// What the client sends to pick a target: the tool and that tool's record IDs.
const actionTargetSchema = z.object({ tool: toolName }).passthrough().transform((value, ctx) => {
  const { tool, ...rest } = value;
  const ids = byName.get(tool).ids?.safeParse(rest);
  if (!ids?.success) { ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid action target' }); return z.NEVER; }
  return { tool, ...ids.data }; // same flat shape in and out, so parsing twice is safe
});

const actionContextSchema = z.object({
  workspace_id: uuid, actor_member_id: uuid, member_role: z.literal('admin'),
  tool: toolName, ids: z.record(uuid), view,
}).strict();

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The card is valid only if its parameters, result view and summary are exactly what
// the action derives from the reviewed context.
const actionProposalSchema = z.object({
  id: uuid, tool: toolName, tier: z.literal(3), summary: z.string().min(1).max(500),
  parameters: view, before: actionContextSchema, after: view, expires_at: z.string().datetime(),
}).strict().superRefine((proposal, ctx) => {
  let plan;
  try {
    const action = byName.get(proposal.tool);
    plan = action.plan(proposal.before.view, action.args.parse(proposal.parameters));
  } catch { plan = null; }
  if (!plan || proposal.before.tool !== proposal.tool || !same(plan.parameters, proposal.parameters)
      || !same(plan.after, proposal.after) || plan.summary !== proposal.summary) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Action proposal mismatch' });
  }
});

const actionResultSchema = z.object({ action: toolName, target_id: uuid }).strict();

module.exports = { ACTION_NAMES, actionTargetSchema, actionContextSchema, actionProposalSchema, actionResultSchema };
