// A durable list of assistant failures for the operator to review (agent_failures).
// Recording must never change what the user sees: every error here is swallowed.
// Chat text, tool arguments, tool results and audio are never passed in.
const logger = require('../../utils/logger');
const { AppError } = require('../../utils/errors');
const { retentionDays } = require('./retention.service');

const TABLE = 'agent_failures';
const MAX_TEXT = 500;
const TIMEOUT_MS = 2000;
// Expected refusals, not faults: bad input, sign-in, limits, a user cancelling.
const IGNORED_STATUS = new Set([400, 401, 403, 404, 429]);
const IGNORED_CODES = new Set([
  'AGENT_REQUEST_CANCELLED', 'AGENT_CONVERSATION_BUSY', 'AGENT_CONVERSATION_FULL', 'AGENT_PROPOSAL_BUSY',
  'AGENT_BUDGET_EXHAUSTED', 'AGENT_BUDGET_MEMBER_EXHAUSTED', 'AGENT_BUDGET_CAPACITY',
  'AGENT_PROPOSAL_EXPIRED', 'AGENT_PROPOSAL_DECIDED', 'AGENT_PROPOSAL_CONFIRMATION_REQUIRED',
]);

// Library and database messages can quote stored values.
const redact = (text) => String(text ?? '')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
  .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 [secret]')
  .replace(/\b(AIza|sk-|eyJ)[\w.-]{12,}/g, '[secret]')
  .replace(/=\([^)]*\)/g, '=([value])')
  .replace(/"[^"]*"/g, '"[value]"')
  .replace(/\+?\d[\d\s-]{7,}\d/g, '[number]')
  .slice(0, MAX_TEXT);

// Stack frames only: the first line repeats the message.
const frames = (err) => String(err?.stack ?? '').split('\n')
  .filter((line) => /^\s+at /.test(line) && !line.includes('node_modules'))
  .slice(0, 6).map((line) => line.trim().replace(process.cwd(), '.'));

function describe(err) {
  const safe = err instanceof AppError;
  return {
    error_code: String((safe ? err.code : err?.code || err?.name) || 'UNKNOWN').slice(0, 100),
    http_status: safe ? err.statusCode : 500,
    message: safe ? redact(err.message) : redact(`${err?.name}: ${err?.message}`),
  };
}

function buildFailure({ source, err, req, conversationId = null, proposalId = null }) {
  if (!err || err.name === 'ZodError') return null;
  const main = describe(err);
  if (IGNORED_CODES.has(main.error_code) || IGNORED_STATUS.has(main.http_status)) return null;
  const cause = err.cause ? describe(err.cause) : null;
  return {
    source, ...main,
    tool: err.agentTool ?? null,
    workspace_id: req?.workspace?.id ?? null,
    member_id: req?.member?.id ?? null,
    user_id: req?.user?.id ?? null,
    request_id: req?.requestId ?? null,
    conversation_id: conversationId,
    proposal_id: proposalId,
    details: {
      stack: frames(err.cause ?? err),
      ...(cause ? { cause: { code: cause.error_code, message: cause.message } } : {}),
      ...(err.details?.providerStatus ? { provider_status: err.details.providerStatus } : {}),
    },
  };
}

async function recordAgentFailure(input) {
  try {
    const row = buildFailure(input);
    if (!row) return;
    const { supabaseAdmin } = require('../../config/supabase');
    const { error } = await supabaseAdmin.from(TABLE).insert(row).abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    if (error) logger.warn('Agent failure could not be recorded', { requestId: row.request_id, code: error.code });
  } catch (err) {
    logger.warn('Agent failure could not be recorded', { error: err?.name });
  }
}

// AGENT_FAILURE_RETENTION_DAYS: same rules as conversation retention (default 90, 0 keeps everything).
async function purgeExpiredFailures({ now = Date.now(), days = retentionDays(process.env.AGENT_FAILURE_RETENTION_DAYS) } = {}) {
  if (days === 0) return { skipped: true };
  const { supabaseAdmin } = require('../../config/supabase');
  const { error } = await supabaseAdmin.from(TABLE).delete().lt('created_at', new Date(now - days * 86400000).toISOString());
  if (error) throw new Error(error.message);
  return { skipped: false };
}

module.exports = { recordAgentFailure, purgeExpiredFailures, buildFailure };
