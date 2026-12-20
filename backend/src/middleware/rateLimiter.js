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
const { withTimeout } = require('../utils/withTimeout');

// The shared Redis connection queues commands while Redis is unreachable (BullMQ
// needs that), so without a bound every request would wait for Redis to come
// back. A limiter that cannot reach its store gives up quickly and lets the
// request through (see passOnStoreError below).
const STORE_COMMAND_TIMEOUT_MS = 1500;

// The store methods are bounded, not the raw commands: rate-limit-redis loads its
// Lua scripts (SCRIPT LOAD) from the constructor and keeps the promise. A timeout on
// that command would reject it with nobody listening, which crashes the process on
// a slow start (unhandled rejection), and would leave the script promise rejected forever.
function boundStoreMethods(store, prefix) {
  const scriptLoads = ['incrementScriptSha', 'getScriptSha'];
  const loaders = { incrementScriptSha: 'loadIncrementScript', getScriptSha: 'loadGetScript' };
  const failed = new Set();

  const watch = (prop) => {
    // Observing the promise also marks it handled, so a failed load cannot crash the process.
    store[prop].catch((err) => {
      failed.add(prop);
      logger.warn(`Rate limiter [${prefix}]: could not load a Redis script, will retry`, { error: err.message });
    });
  };
  const reloadFailedScripts = () => {
    for (const prop of scriptLoads) {
      if (!failed.has(prop)) continue;
      failed.delete(prop);
      store[prop] = store[loaders[prop]]();
      watch(prop);
    }
  };
  scriptLoads.forEach(watch);

  for (const method of ['increment', 'decrement', 'resetKey', 'get']) {
    if (typeof store[method] !== 'function') continue;
    const original = store[method].bind(store);
    store[method] = (...args) => {
      reloadFailedScripts();
      return withTimeout(Promise.resolve().then(() => original(...args)), STORE_COMMAND_TIMEOUT_MS, 'rate-limit store command');
    };
  }
  return store;
}

function buildStore(prefix) {
  try {
    const redis = getRedis();
    if (!redis || typeof redis.call !== 'function') {
      logger.warn(`Rate limiter [${prefix}]: Redis client unavailable or missing .call() — falling back to in-memory store. Rate limits will NOT be shared across instances.`);
      return undefined;
    }
    const store = new RedisStore({ sendCommand: (...args) => redis.call(...args), prefix });
    return boundStoreMethods(store, prefix);
  } catch (err) {
    logger.warn(`Rate limiter [${prefix}]: failed to initialize Redis store — falling back to in-memory store`, { error: err.message });
    return undefined;
  }
}

// Per-user key — only safe to use on limiters mounted AFTER requireAuth.
const perUserKey = (req) => req.user?.id || req.ip;

// Pre-auth / identity-agnostic routes are keyed by IP only.
const perIpKey = (req) => req.ip;

const createLimiter = (prefix, windowMs, max, message, { keyGenerator = perIpKey } = {}) =>
  rateLimit({
    windowMs,
    max,
    store: buildStore(prefix),
    standardHeaders: true,
    legacyHeaders: false,
    // Fail open: a Redis outage must not turn into a login outage. The cost is no
    // rate limiting until Redis is back, so store errors are logged (and should be alerted on).
    passOnStoreError: true,
    keyGenerator,
    message: { error: { code: 'RATE_LIMITED', message } },
    skip: () => process.env.NODE_ENV === 'test',
  });

// Auth endpoints: 5 / min per IP (no authenticated identity exists yet)
const authLimiter = createLimiter(
  'rl:auth:',
  60 * 1000,
  5,
  'Too many auth attempts. Try again in a minute.',
  { keyGenerator: perIpKey }
);

// Token refresh is silent and automatic (every open tab, every expiry), so it
// must not share the 5/min budget meant for people typing passwords: a family
// on one Wi-Fi/carrier NAT shares an IP and used to lock each other out
// (RISK-003). Refresh needs a valid refresh cookie, so it is not guessable.
const refreshLimiter = createLimiter(
  'rl:refresh:',
  60 * 1000,
  60,
  'Too many session refreshes. Try again in a minute.',
  { keyGenerator: perIpKey }
);

// Per-account limits that do NOT depend on the client IP (which a caller who
// can reach the API directly can spoof with X-Forwarded-For).
//
// Each action has its own counter. They used to share one, so anyone could
// burn the 10 attempts of a person they knew the e-mail address of by
// calling the (free, unauthenticated) forgot-password and resend endpoints,
// and that person's next login then answered 429.
const emailKey = (action) => (req) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return email ? `${action}:email:${email}` : `${action}:ip:${req.ip}`;
};

// Credential-guessing protection: 10 login attempts per 15 minutes per account.
const accountLimiter = createLimiter(
  'rl:account:',
  15 * 60 * 1000,
  10,
  'Too many attempts for this account. Try again in a few minutes.',
  { keyGenerator: emailKey('login') }
);

// Mail-sending actions get their own, smaller budget so they cannot be used to
// exhaust the login budget (or to flood someone's inbox).
const forgotPasswordAccountLimiter = createLimiter(
  'rl:account:',
  15 * 60 * 1000,
  5,
  'Too many reset requests for this account. Try again in a few minutes.',
  { keyGenerator: emailKey('forgot') }
);

const resendAccountLimiter = createLimiter(
  'rl:account:',
  15 * 60 * 1000,
  5,
  'Too many verification requests for this account. Try again in a few minutes.',
  { keyGenerator: emailKey('resend') }
);

// Change-password verifies "current password" with a real sign-in, so it is a
// password-guessing oracle for anyone holding an access token. Keyed per user
// (the route sits behind requireAuth), 5 attempts per 15 minutes.
const changePasswordLimiter = createLimiter(
  'rl:change-password:',
  15 * 60 * 1000,
  5,
  'Too many password change attempts. Try again in a few minutes.',
  { keyGenerator: perUserKey }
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
  { keyGenerator: perIpKey }
);

// General API, per authenticated user: 200 / min per user. Mounted AFTER
// requireAuth on authenticated route trees.
const userGeneralLimiter = createLimiter(
  'rl:general-user:',
  60 * 1000,
  200,
  'Request limit reached. Slow down.',
  { keyGenerator: perUserKey }
);

// Test-notification button: it makes a real FCM call, so keep it to a handful per minute per user.
const pushTestLimiter = createLimiter(
  'rl:push-test:',
  60 * 1000,
  5,
  'Too many test notifications. Wait a minute and try again.',
  { keyGenerator: perUserKey }
);

module.exports = {
  authLimiter,
  refreshLimiter,
  accountLimiter,
  forgotPasswordAccountLimiter,
  resendAccountLimiter,
  changePasswordLimiter,
  inviteLimiter,
  uploadLimiter,
  publicLookupLimiter,
  generalLimiter,
  userGeneralLimiter,
  pushTestLimiter,
};
