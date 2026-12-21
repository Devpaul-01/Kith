// src/utils/redisLock.js
//
// Minimal single-instance Redis lock (SET NX PX + compare-and-delete release).
// Used to keep two processes from running the same notification work at once:
// the outbox scan (one scanner fleet-wide) and the per-delivery send guard.
// It is a mutual-exclusion aid, not a correctness proof on its own - callers
// pair it with idempotent, conditional DB updates and stable BullMQ job ids.

const crypto = require('crypto');

// Only deletes the key if it still holds OUR token, so a lock that expired and
// was re-acquired by someone else is never released by the previous owner.
const RELEASE_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end`;

/**
 * @returns {Promise<string|null>} an ownership token, or null if already held.
 */
async function acquireLock(redis, key, ttlMs) {
  const token = crypto.randomUUID();
  const res = await redis.set(key, token, 'PX', ttlMs, 'NX');
  return res === 'OK' ? token : null;
}

/** @returns {Promise<boolean>} true if this call released the lock. */
async function releaseLock(redis, key, token) {
  if (!token) return false;
  const res = await redis.eval(RELEASE_SCRIPT, 1, key, token);
  return res === 1;
}

module.exports = { acquireLock, releaseLock };
