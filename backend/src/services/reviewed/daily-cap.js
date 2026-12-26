// A per-workspace daily allowance for actions that send messages to members.
const { getRedis } = require('../../config/redis');
const { ConflictError, BusinessRuleError } = require('../../utils/errors');
const { unavailable } = require('./shared');

const DAY_SECONDS = 24 * 60 * 60;
const limitFor = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
};
const key = (kind, workspaceId) => `agent:daily:${kind}:${workspaceId}:${new Date().toISOString().slice(0, 10)}`;

/** Refuse to draft a card once the day's allowance is used. */
async function assertCapAvailable({ kind, workspaceId, limit }) {
  let used;
  try { used = Number(await getRedis().get(key(kind, workspaceId))) || 0; } catch { throw unavailable(); }
  if (used >= limit) throw new BusinessRuleError(`The daily limit of ${limit} has been reached. Try again tomorrow.`);
}

/** Atomically take one use just before sending. Nothing is sent when it cannot be counted. */
async function claimCap({ kind, workspaceId, limit }) {
  let used;
  try {
    const redis = getRedis();
    used = await redis.incr(key(kind, workspaceId));
    if (used === 1) await redis.expire(key(kind, workspaceId), DAY_SECONDS * 2);
  } catch { throw unavailable(); }
  if (used > limit) throw new ConflictError('The daily limit has been reached');
}

module.exports = { assertCapAvailable, claimCap, limitFor };
