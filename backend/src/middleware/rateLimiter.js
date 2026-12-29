// src/middleware/rateLimiter.js
//
// Rate limiting is backed by the shared Redis instance already used for
// BullMQ, via rate-limit-redis, so limits are correctly shared across
// every instance behind the load balancer instead of each instance
// keeping its own independent in-memory counters.
//
// Two distinct limiters cover two distinct threat models:
//
//   generalLimiter   — mounted globally in app.js, BEFORE any auth
//                       middleware runs on any route (including public
//                       ones). req.user is therefore never populated at
//                       the point this limiter's keyGenerator executes,
//                       so it is IP-keyed by design, not by accident.
//                       It exists to give every request — authenticated
//                       or not — a baseline defense-in-depth ceiling.
//
//   userGeneralLimiter — mounted AFTER requireAuth (inside
//                       workspace.routes.js and auth.routes.js's
//                       authenticated section), where req.user.id is
//                       guaranteed to be populated. This is the limiter
//                       that actually delivers per-user throttling.

const rateLimit = require('express-rate-limit');
// rate-limit-redis v4's CJS export is { RedisStore, default }, not a bare
// constructor — `require('rate-limit-redis')` alone is not `new`-able.
const { RedisStore } = require('rate-limit-redis');
const { getRedis } = require('../config/redis');
const logger = require('../utils/logger');
const { withRedisDeadline } = require('../utils/redis-deadline');
const { ResilientRateLimitStore } = require('./resilient-rate-limit-store');

function buildStore(prefix, fallbackOnError) {
  try {
    const redis = getRedis();
    if (!redis || typeof redis.call !== 'function') {
      logger.warn(`Rate limiter [${prefix}]: Redis client unavailable or missing .call() — falling back to in-memory store. Rate limits will NOT be shared across instances.`);
      return undefined;
    }
    const store = new RedisStore({
      sendCommand: (...args) => withRedisDeadline(redis, () => redis.call(...args)),
      prefix,
    });
    // The library loads scripts eagerly. Observe failures until increment()
    // retries them, so starting with Redis offline cannot crash the process.
    store.incrementScriptSha.catch(() => {});
    store.getScriptSha.catch(() => {});
    return fallbackOnError ? new ResilientRateLimitStore(store, prefix) : store;
  } catch (err) {
    logger.warn(`Rate limiter [${prefix}]: failed to initialize Redis store — falling back to in-memory store`, { error: err.message });
    return undefined;
  }
}

// Per-user key — only safe to use on limiters mounted AFTER requireAuth.
const perUserKey = (req) => req.user?.id || req.ip;

// Pre-auth / identity-agnostic routes are keyed by IP only.
const perIpKey = (req) => req.ip;

const createLimiter = (prefix, windowMs, max, message, { keyGenerator = perIpKey, fallbackOnError = false } = {}) =>
  rateLimit({
    windowMs,
    max,
    store: buildStore(prefix, fallbackOnError),
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    message: { error: { code: 'RATE_LIMITED', message } },
    skip: (req) => process.env.NODE_ENV === 'test',
  });

// Auth endpoints: 5 / min per IP (no authenticated identity exists yet)
const authLimiter = createLimiter(
  'rl:auth:',
  60 * 1000,
  5,
  'Too many auth attempts. Try again in a minute.',
  { keyGenerator: perIpKey }
);

// Invite acceptance: 10 / hour per user
const inviteLimiter = createLimiter(
  'rl:invite:',
  60 * 60 * 1000,
  10,
  'Too many invite attempts. Try again later.',
  { keyGenerator: perUserKey }
);

// File upload URL generation: 20 / hour per user
const uploadLimiter = createLimiter(
  'rl:upload:',
  60 * 60 * 1000,
  20,
  'Upload limit reached. Try again later.',
  { keyGenerator: perUserKey }
);

// Public, unauthenticated lookup endpoints (invite preview, public
// container view): tighter IP-based limiter tuned against token-space
// enumeration, since generalLimiter's 200/min is too loose on its own.
const publicLookupLimiter = createLimiter(
  'rl:public-lookup:',
  60 * 1000,
  30,
  'Too many requests. Please slow down and try again shortly.',
  { keyGenerator: perIpKey }
);

// General API baseline: 200 / min per IP. Mounted globally, before auth
// resolves — this is intentionally IP-based (see header comment above).
const generalLimiter = createLimiter(
  'rl:general-ip:',
  60 * 1000,
  200,
  'Request limit reached. Slow down.',
  { keyGenerator: perIpKey, fallbackOnError: true }
);

// General API, per authenticated user: 200 / min per user. Mounted AFTER
// requireAuth on authenticated route trees.
const userGeneralLimiter = createLimiter(
  'rl:general-user:',
  60 * 1000,
  200,
  'Request limit reached. Slow down.',
  { keyGenerator: perUserKey, fallbackOnError: true }
);

// Agent chat: 20 / min per authenticated user, across all workspaces.
// This caps model turns separately from the loop's model/tool-call limits.
const agentLimiter = createLimiter(
  'rl:agent:',
  60 * 1000,
  20,
  'Agent request limit reached. Try again in a minute.',
  { keyGenerator: perUserKey, fallbackOnError: true }
);

// Voice transcription: 10 / min per user. A model call, but separate so a
// recording does not use up the chat allowance.
const agentVoiceLimiter = createLimiter(
  'rl:agent-voice:',
  60 * 1000,
  10,
  'Too many recordings. Try again in a minute.',
  { keyGenerator: perUserKey, fallbackOnError: true }
);

// Proposal status/approve/reject/confirm: 60 / min per user. These never call
// the model, so they must not consume the chat allowance (a card's status
// poll would otherwise block the next message).
const agentActionLimiter = createLimiter(
  'rl:agent-action:',
  60 * 1000,
  60,
  'Too many approval requests. Try again in a minute.',
  { keyGenerator: perUserKey, fallbackOnError: true }
);

// Conversation list/load/rename/delete: 120 / min per user. Database reads only.
const agentHistoryLimiter = createLimiter(
  'rl:agent-history:',
  60 * 1000,
  120,
  'Too many conversation requests. Try again in a minute.',
  { keyGenerator: perUserKey, fallbackOnError: true }
);

module.exports = {
  authLimiter,
  inviteLimiter,
  uploadLimiter,
  publicLookupLimiter,
  generalLimiter,
  userGeneralLimiter,
  agentLimiter,
  agentVoiceLimiter,
  agentActionLimiter,
  agentHistoryLimiter,
};
