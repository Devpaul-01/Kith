const { randomUUID } = require('crypto');
const { z } = require('zod');
const { getRedis } = require('../../config/redis');
const { TTL, agentBudgetKey, agentGlobalBudgetKey } = require('../../config/redis-keys');
const { ForbiddenError, ValidationError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { assertAgentContext } = require('./context.service');
const { providerError } = require('../providers/provider-errors');
const { tokenUsageSchema } = require('../validators/provider-metadata.validator');
const { budgetConfigSchema, reservationSchema, reserveReplySchema, settleReplySchema, globalReplySchema } = require('../validators/budget.validator');
const { RESERVE_SCRIPT, SETTLE_SCRIPT, STATUS_SELF_SCRIPT, STATUS_ALL_SCRIPT, GLOBAL_SCRIPT } = require('./budget-scripts');

// Backup counters for when Redis cannot be reached: the normal limits, counted
// per server process. They start at zero and are lost on restart, so they bound
// an outage rather than replace the shared allowance.
const localCounters = new Map();
const LOCAL_COUNTER_MAX = 10000;

function localCounter(key, expiresAtMs, nowMs) {
  let counter = localCounters.get(key);
  if (!counter) {
    if (localCounters.size >= LOCAL_COUNTER_MAX) {
      for (const [name, value] of localCounters) if (value.expiresAtMs <= nowMs) localCounters.delete(name);
      if (localCounters.size >= LOCAL_COUNTER_MAX) localCounters.delete(localCounters.keys().next().value);
    }
    counter = { used: 0, expiresAtMs };
    localCounters.set(key, counter);
  }
  return counter;
}

function resetLocalBudget() { localCounters.clear(); }

function budgetWindow(period, timestamp) {
  const date = new Date(timestamp);
  if (!Number.isSafeInteger(timestamp) || Number.isNaN(date.getTime())) {
    throw providerError('AGENT_BUDGET_UNAVAILABLE');
  }
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = period === 'day' ? date.getUTCDate() : 1;
  return {
    windowStartMs: Date.UTC(year, month, day),
    resetAtMs: period === 'day' ? Date.UTC(year, month, day + 1) : Date.UTC(year, month + 1, 1),
  };
}

/** Workspace identity is captured from authenticated middleware, never model data. */
function createWorkspaceBudget({ context, limit, period, timeoutMs = 3000, memberShare, globalDayLimit, globalMinuteLimit, admissionTokens, redisFactory = getRedis, now = Date.now } = {}) {
  assertAgentContext(context);
  if (!z.string().uuid().safeParse(context.workspace.id).success) throw new ForbiddenError('Active workspace membership required');
  const parsed = budgetConfigSchema.safeParse({
    limit, period, timeoutMs,
    ...(memberShare !== undefined ? { memberShare } : {}),
    ...(globalDayLimit !== undefined ? { globalDayLimit } : {}),
    ...(globalMinuteLimit !== undefined ? { globalMinuteLimit } : {}),
    ...(admissionTokens !== undefined ? { admissionTokens } : {}),
  });
  if (!parsed.success || typeof redisFactory !== 'function' || typeof now !== 'function') {
    throw providerError('AGENT_BUDGET_CONFIGURATION');
  }
  const config = parsed.data;
  const workspaceId = context.workspace.id.toLowerCase();
  const actorUserId = context.userId;
  const memberId = context.member.id;
  // 0 turns the member cap off; a share of 1 is the whole allowance.
  const memberLimit = config.memberShare >= 1 ? 0 : Math.max(1, Math.floor(config.limit * config.memberShare));
  // One budget serves one turn: only its first reservation is an admission check.
  let admitted = false;
  const globalEnabled = config.globalDayLimit > 0 || config.globalMinuteLimit > 0;
  // Holds taken from the backup counter during this turn.
  const localHolds = new Map();

  // The process-wide ceiling is checked first so a denial never touches a workspace counter.
  async function globalCommand(amount, mode) {
    const dayStart = budgetWindow('day', now()).windowStartMs;
    const raw = await command(GLOBAL_SCRIPT, agentGlobalBudgetKey(dayStart), [
      config.globalDayLimit, config.globalMinuteLimit, amount,
      dayStart + 86400000 + TTL.AGENT_BUDGET_RETENTION_SECONDS * 1000, mode,
    ]);
    if (raw === null) return null;
    const reply = globalReplySchema.safeParse(raw);
    if (!reply.success) throw providerError('AGENT_BUDGET_UNAVAILABLE');
    return reply.data[0];
  }

  async function command(script, key, args) {
    let timer;
    try {
      const redis = redisFactory();
      // The shared BullMQ client retries indefinitely. Budget checks have their
      // own deadline and require a ready connection. During an outage the
      // caller falls back to the local backup counter.
      if (redis?.status !== 'ready' || typeof redis.eval !== 'function') throw providerError('AGENT_BUDGET_UNAVAILABLE');
      const deadline = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(providerError('AGENT_BUDGET_UNAVAILABLE')), config.timeoutMs);
      });
      return await Promise.race([redis.eval(script, 1, key, ...args), deadline]);
    } catch {
      logger.warn('Agent token budget unavailable; using the local backup counter', { workspaceId, actorUserId });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function reserveLocally(tokens) {
    const nowMs = now();
    const window = budgetWindow(config.period, nowMs);
    const day = budgetWindow('day', nowMs);
    const minuteStartMs = Math.floor(nowMs / 60000) * 60000;
    // Like the shared minute window, this one is never refunded.
    const minute = config.globalMinuteLimit
      ? [`gm:${minuteStartMs}`, config.globalMinuteLimit, minuteStartMs + 60000, 'AGENT_BUDGET_CAPACITY'] : null;
    const scopes = [
      [`w:${workspaceId}:${window.windowStartMs}`, config.limit, window.resetAtMs, 'AGENT_BUDGET_EXHAUSTED'],
      ...(memberLimit ? [[`m:${workspaceId}:${memberId}:${window.windowStartMs}`, memberLimit, window.resetAtMs, 'AGENT_BUDGET_MEMBER_EXHAUSTED']] : []),
      ...(config.globalDayLimit ? [[`g:${day.windowStartMs}`, config.globalDayLimit, day.resetAtMs, 'AGENT_BUDGET_CAPACITY']] : []),
    ];
    if (tokens > (memberLimit || config.limit)) throw providerError('AGENT_BUDGET_REQUEST_TOO_LARGE');
    const take = ([key, limit, resetAtMs, code]) => {
      const counter = localCounter(key, resetAtMs, nowMs);
      if (counter.used + tokens > limit) throw providerError(code, undefined, resetAtMs);
      return counter;
    };
    // Every scope is checked before any is charged.
    const counters = scopes.map(take);
    const minuteCounter = minute && take(minute);
    for (const counter of counters) counter.used += tokens;
    if (minuteCounter) minuteCounter.used += tokens;
    const id = randomUUID();
    localHolds.set(id, { tokens, counters });
    return Object.freeze({ id, workspaceId, period: config.period, ...window, reservedTokens: tokens, local: true });
  }

  function settleLocally(id, actual) {
    const hold = localHolds.get(id);
    if (!hold) return { state: 'unavailable' };
    localHolds.delete(id);
    // Unknown usage keeps the hold, as the shared counter does.
    if (actual !== '') for (const counter of hold.counters) counter.used = Math.max(0, counter.used + Number(actual) - hold.tokens);
    return { state: 'unavailable' };
  }

  /**
   * Read-only view of this window's usage; null when Redis cannot be reached.
   * With everyone: true, also every member's counter (callers must be admins).
   */
  async function readUsage({ everyone = false } = {}) {
    const window = budgetWindow(config.period, now());
    const key = agentBudgetKey(workspaceId, config.period, window.windowStartMs);
    const raw = await command(everyone ? STATUS_ALL_SCRIPT : STATUS_SELF_SCRIPT, key, everyone ? [] : [memberId]);
    if (raw === null) return null;
    const fields = z.array(z.string()).safeParse(raw);
    if (!fields.success) throw providerError('AGENT_BUDGET_UNAVAILABLE');
    const stored = new Map();
    if (everyone) {
      if (fields.data.length % 2 !== 0) throw providerError('AGENT_BUDGET_UNAVAILABLE');
      for (let i = 0; i < fields.data.length; i += 2) stored.set(fields.data[i], Number(fields.data[i + 1]));
    } else {
      if (fields.data.length !== 3) throw providerError('AGENT_BUDGET_UNAVAILABLE');
      stored.set('used', Number(fields.data[0]));
      stored.set('limit', Number(fields.data[1]));
      stored.set(`m:${memberId}`, Number(fields.data[2]));
    }
    const counter = (value) => (Number.isFinite(value) && value >= 0 ? value : 0);
    const members = new Map();
    if (everyone) {
      for (const [name, value] of stored) if (name.startsWith('m:')) members.set(name.slice(2), counter(value));
    }
    // A rolling deployment cannot raise an active window's stored allowance.
    const storedLimit = stored.get('limit');
    const workspaceLimit = Math.min(storedLimit > 0 ? storedLimit : config.limit, config.limit);
    return {
      windowStartMs: window.windowStartMs,
      resetAtMs: window.resetAtMs,
      workspace: { used: counter(stored.get('used')), limit: workspaceLimit },
      member: {
        used: counter(stored.get(`m:${memberId}`)),
        limit: memberLimit > 0 ? Math.min(memberLimit, workspaceLimit) : workspaceLimit,
      },
      members,
    };
  }

  return Object.freeze({
    /** Read-only view of this window's usage; null when Redis cannot be reached. */
    usage: readUsage,

    async reserve({ tokens } = {}) {
      if (!Number.isSafeInteger(tokens) || tokens < 0 || tokens > 1000000000) throw new ValidationError('Invalid agent token reservation');
      const id = randomUUID();
      let window = budgetWindow(config.period, now());
      const minRemaining = admitted ? 0 : Math.min(config.admissionTokens, memberLimit || config.limit, config.limit);
      let globalHeld = false;
      if (globalEnabled && tokens > 0) {
        const verdict = await globalCommand(tokens, 'reserve');
        if (verdict === 'day_capacity' || verdict === 'minute_capacity') {
          logger.warn('Agent global capacity reached', { workspaceId, actorUserId, ceiling: verdict });
          const retryAtMs = verdict === 'day_capacity' ? budgetWindow('day', now()).resetAtMs : now() + 60000;
          throw providerError('AGENT_BUDGET_CAPACITY', undefined, retryAtMs);
        }
        globalHeld = verdict === 'ok';
      }
      const giveBack = async () => { if (globalHeld) await globalCommand(-tokens, 'adjust').catch(() => {}); };
      // Redis time detects clock skew or a reset while the command was queued.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const key = agentBudgetKey(workspaceId, config.period, window.windowStartMs);
        const raw = await command(RESERVE_SCRIPT, key, [
          window.windowStartMs, window.resetAtMs, config.limit, tokens, id,
          window.resetAtMs + TTL.AGENT_BUDGET_RETENTION_SECONDS * 1000,
          memberId, memberLimit, minRemaining,
        ]);
        if (raw === null) { await giveBack(); return reserveLocally(tokens); }
        const parsedReply = reserveReplySchema.safeParse(raw);
        if (!parsedReply.success) { await giveBack(); throw providerError('AGENT_BUDGET_UNAVAILABLE'); }
        const [state, value] = parsedReply.data;
        if (state === 'stale') {
          window = budgetWindow(config.period, value);
          continue;
        }
        if (state === 'reserved') {
          admitted = true;
          return Object.freeze({ id, workspaceId, period: config.period, ...window, reservedTokens: tokens });
        }
        await giveBack();
        if (state === 'too_large') throw providerError('AGENT_BUDGET_REQUEST_TOO_LARGE');
        if (state === 'member_exhausted') {
          logger.info('Agent member token share exhausted', { workspaceId, actorUserId, memberId, resetAtMs: window.resetAtMs });
          throw providerError('AGENT_BUDGET_MEMBER_EXHAUSTED', undefined, window.resetAtMs);
        }
        if (state === 'exhausted' || state === 'blocked') {
          logger.info('Agent workspace token allowance exhausted', { workspaceId, actorUserId, resetAtMs: window.resetAtMs });
          throw providerError('AGENT_BUDGET_EXHAUSTED', undefined, window.resetAtMs);
        }
        throw providerError('AGENT_BUDGET_UNAVAILABLE');
      }
      await giveBack();
      throw providerError('AGENT_BUDGET_UNAVAILABLE');
    },

    async settle({ reservation, usage = null } = {}) {
      const parsedUsage = tokenUsageSchema.nullable().safeParse(usage);
      if (!parsedUsage.success && reservation !== null) throw new ValidationError('Invalid agent token usage');
      return reconcile(reservation, parsedUsage.data ? String(parsedUsage.data.totalTokens) : '');
    },

    /**
     * Return a hold in full when the provider provably did no work (no
     * response was received). Idempotent: an already settled reservation is
     * left as it is.
     */
    async release({ reservation } = {}) {
      return reconcile(reservation, '0');
    },
  });

  async function reconcile(reservation, actual) {
    if (reservation === null) return { state: 'unavailable' };
    // Taken during an outage: reconcile only the backup counter, never Redis.
    if (reservation?.local) return settleLocally(reservation.id, actual);
    const parsedReservation = reservationSchema.safeParse(reservation);
    if (!parsedReservation.success) throw new ValidationError('Invalid agent token reservation');
    const ticket = parsedReservation.data;
    if (ticket.workspaceId !== workspaceId) throw new ForbiddenError('The reservation belongs to another workspace');
    const expectedWindow = budgetWindow(ticket.period, ticket.windowStartMs);
    if (ticket.windowStartMs !== expectedWindow.windowStartMs || ticket.resetAtMs !== expectedWindow.resetAtMs) {
      throw new ValidationError('Invalid agent budget window');
    }
    const key = agentBudgetKey(workspaceId, ticket.period, ticket.windowStartMs);
    const raw = await command(SETTLE_SCRIPT, key, [ticket.id, actual]);
    if (raw === null) return { state: 'unavailable' };
    const parsedReply = settleReplySchema.safeParse(raw);
    if (!parsedReply.success || !['settled', 'held'].includes(parsedReply.data[0])) throw providerError('AGENT_BUDGET_UNAVAILABLE');
    const [state, usedTokens, chargedTokens, applied] = parsedReply.data;
    logger.info('Agent token reservation reconciled', { workspaceId, actorUserId, reservationId: ticket.id, state, usedTokens, chargedTokens });
    // Only the call that settled the reservation moves the process-wide counter.
    if (globalEnabled && applied === '1' && Number(chargedTokens) !== ticket.reservedTokens) {
      await globalCommand(Number(chargedTokens) - ticket.reservedTokens, 'adjust').catch(() => {});
    }
    return { state, usedTokens, chargedTokens };
  }
}

module.exports = { createWorkspaceBudget, resetLocalBudget };
