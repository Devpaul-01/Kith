const { supabaseAdmin } = require('../../config/supabase');
const { AppError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { assertAgentContext } = require('./context.service');
const { createWorkspaceBudget } = require('./budget.service');

/** One place for the allowance settings, so a chat turn and the usage view always agree. */
function createAgentBudget(context) {
  return createWorkspaceBudget({
    context,
    limit: process.env.AGENT_WORKSPACE_TOKEN_LIMIT ?? 2000000,
    period: process.env.AGENT_BUDGET_PERIOD ?? 'day',
    timeoutMs: process.env.AGENT_BUDGET_TIMEOUT_MS ?? 3000,
    // One member may use this share of the workspace allowance; 1 removes the cap.
    memberShare: process.env.AGENT_MEMBER_SHARE ?? 0.5,
    // Process-wide ceilings across all workspaces; unset or 0 means no ceiling.
    globalDayLimit: process.env.AGENT_GLOBAL_TOKEN_LIMIT ?? 0,
    globalMinuteLimit: process.env.AGENT_GLOBAL_TOKENS_PER_MINUTE ?? 0,
    // A turn that starts with less than this left would fail on a later model call, after its
    // reads, so its first reservation is refused up front instead.
    admissionTokens: process.env.AGENT_MIN_TURN_TOKENS ?? 20000,
  });
}

const percent = (used, limit) => (limit > 0 ? Math.min(100, Math.floor((used * 100) / limit)) : 0);

/**
 * Percentages only, never token counts: enough to warn and to see who is using the
 * allowance, without exposing the model's pricing unit. Members get their own share and
 * the workspace total; admins also get each member's use, which the server decides from
 * the authenticated role and never from the request.
 */
async function getUsage({ context } = {}) {
  assertAgentContext(context);
  const isAdmin = context.member.role === 'admin';
  const view = await createAgentBudget(context).usage({ everyone: isAdmin });
  // Metering is unavailable (for example Redis is down): say so rather than showing zero.
  if (view === null) return { available: false };

  const result = {
    available: true,
    resets_at: new Date(view.resetAtMs).toISOString(),
    workspace: { used_pct: percent(view.workspace.used, view.workspace.limit) },
    you: {
      used_pct: percent(view.member.used, view.member.limit),
      share_pct: percent(view.member.limit, view.workspace.limit),
    },
  };
  if (!isAdmin) return result;

  const ids = [...view.members].filter(([, used]) => used > 0).map(([id]) => id);
  const names = new Map();
  if (ids.length > 0) {
    const { data, error } = await supabaseAdmin
      .from('workspace_members')
      .select('id, display_name')
      .eq('workspace_id', context.workspace.id)
      .in('id', ids);
    if (error) {
      logger.error('Agent usage member names could not be read', { workspaceId: context.workspace.id, message: error.message });
      throw new AppError('Usage could not be read. Please try again.', 503, 'AGENT_USAGE_UNAVAILABLE');
    }
    for (const row of data ?? []) names.set(row.id, row.display_name);
  }
  // Only members of this workspace are listed; a counter whose member no longer resolves is skipped.
  result.members = ids.filter((id) => names.has(id))
    .map((id) => ({
      member_id: id,
      display_name: names.get(id),
      used_pct: percent(view.members.get(id), view.workspace.limit),
      share_used_pct: percent(view.members.get(id), view.member.limit),
    }))
    .sort((a, b) => b.used_pct - a.used_pct || a.display_name.localeCompare(b.display_name));
  return result;
}

module.exports = { createAgentBudget, getUsage };
