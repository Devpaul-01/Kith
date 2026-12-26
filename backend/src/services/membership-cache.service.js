// src/services/membership-cache.service.js
//
// Short-lived (30s) Redis cache for requireMembership's per-request
// lookup of { member, workspace }. requireMembership runs on every
// single route in workspace.routes.js — dozens of endpoints — so this
// removes two DB round trips (workspace_members + workspaces) from the
// hot path for the large majority of requests, which arrive in bursts
// from the same user within a short window (e.g. a dashboard screen
// firing several sub-requests).
//
// SECURITY TRADEOFF (explicit, by design): authorization-relevant fields
// — role, is_active — are part of the cached payload. A change made
// through updateMember/deleteMember/deleteWorkspace is invalidated
// immediately via invalidateMembership()/invalidateWorkspace() below, so
// the only residual staleness window is for state changes made OUTSIDE
// this application (e.g. a direct DB edit) or any future write path that
// forgets to call invalidate — bounded to a maximum of
// TTL.MEMBERSHIP_CACHE_SECONDS (30s) either way.
//
// A request can read the database just before a removal commits and write what it
// read just after the cache was cleared, which would keep a removed member signed
// in until that entry expired. So invalidating also leaves a short-lived "fence":
// while it exists, cached entries are ignored and the database is asked. It
// outlives any entry written by a request that was already in flight.
//
// Fails open on Redis errors: a cache miss/error just means "fetch from
// Postgres like before," never a wrongly-granted or wrongly-denied
// request.

const { getRedis } = require('../config/redis');
const { TTL, membershipKey, membershipFenceKey } = require('../config/redis-keys');
const logger = require('../utils/logger');

async function getCachedMembership(workspaceId, userId) {
  try {
    const redis = getRedis();
    const [raw, userFence, workspaceFence] = await Promise.all([
      redis.get(membershipKey(workspaceId, userId)),
      redis.get(membershipFenceKey(workspaceId, userId)),
      redis.get(membershipFenceKey(workspaceId)),
    ]);
    if (!raw || userFence || workspaceFence) return null;
    return JSON.parse(raw);
  } catch (err) {
    logger.warn('Membership cache read failed — falling back to DB', { workspaceId, userId, error: err.message });
    return null;
  }
}

async function setCachedMembership(workspaceId, userId, payload) {
  try {
    const redis = getRedis();
    await redis.set(
      membershipKey(workspaceId, userId),
      JSON.stringify(payload),
      'EX',
      TTL.MEMBERSHIP_CACHE_SECONDS
    );
  } catch (err) {
    logger.warn('Membership cache write failed', { workspaceId, userId, error: err.message });
  }
}

/** Invalidate one user's cached membership in one workspace. */
async function invalidateMembership(workspaceId, userId) {
  if (!workspaceId || !userId) return;
  try {
    const redis = getRedis();
    await redis.set(membershipFenceKey(workspaceId, userId), '1', 'EX', TTL.MEMBERSHIP_FENCE_SECONDS);
    await redis.del(membershipKey(workspaceId, userId));
  } catch (err) {
    logger.warn('Membership cache invalidation failed', { workspaceId, userId, error: err.message });
  }
}

/**
 * Invalidate every cached membership for a workspace (e.g. on workspace
 * deletion). Uses SCAN rather than KEYS to avoid blocking Redis on large
 * keyspaces.
 */
async function invalidateWorkspace(workspaceId) {
  try {
    const redis = getRedis();
    await redis.set(membershipFenceKey(workspaceId), '1', 'EX', TTL.MEMBERSHIP_FENCE_SECONDS);
    const pattern = membershipKey(workspaceId, '*');
    let cursor = '0';
    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;
      if (keys.length) await redis.del(...keys);
    } while (cursor !== '0');
  } catch (err) {
    logger.warn('Workspace-wide membership cache invalidation failed', { workspaceId, error: err.message });
  }
}

module.exports = {
  getCachedMembership,
  setCachedMembership,
  invalidateMembership,
  invalidateWorkspace,
};
