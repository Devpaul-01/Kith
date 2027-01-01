// src/services/avatar.service.js
//
// Profile pictures of OTHER people. users.avatar_url holds a private storage path (or the
// https URL a Google sign-in supplied), so a browser cannot load it directly. Every list
// that names people resolves pictures here: one member query and one signing call per
// response, however many rows it has.
//
// Rules:
//  - only a path inside that same user's avatar folder is ever signed;
//  - external URLs are limited to Google's image host: the value comes from sign-up
//    metadata a user controls, and loading an arbitrary host would tell its owner the IP
//    address of everyone who views them;
//  - removed members and deleted accounts show initials: their photo is no longer shared;
//  - a failure means "no picture", never a failed request.

const { supabaseAdmin } = require('../config/supabase');
const { generateDownloadUrls, isOwnAvatarPath } = require('./storage.service');
const logger = require('../utils/logger');

const SIGNED_TTL_SECONDS = 24 * 60 * 60;
// A signed URL is reused for half its life, so a refetch does not hand the browser a new
// address (and a fresh download and flicker) for a picture that has not changed. A new
// upload gets a new path, so it is never hidden by this cache.
const REUSE_MS = (SIGNED_TTL_SECONDS / 2) * 1000;
const MAX_CACHED = 5000;
const ID_CHUNK_SIZE = 100;
const EXTERNAL_HOSTS = /(^|\.)googleusercontent\.com$/i;

const signedCache = new Map(); // path -> { url, until }

function isAllowedExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && EXTERNAL_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

/** The stored value if it may be shown to other people, else null. */
function shareableAvatar(userId, stored) {
  if (!userId || !stored) return null;
  return isOwnAvatarPath(userId, stored) || isAllowedExternalUrl(stored) ? stored : null;
}

/** Map of memberId -> stored value, for current members of this workspace with a picture. */
async function storedAvatars(workspaceId, memberIds) {
  const ids = [...new Set(memberIds.filter(Boolean))];
  const found = new Map();

  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    const { data, error } = await supabaseAdmin
      .from('workspace_members')
      .select('id, user_id, deleted_at, users:user_id(avatar_url, deleted_at)')
      .eq('workspace_id', workspaceId)
      .in('id', ids.slice(i, i + ID_CHUNK_SIZE));
    if (error) throw new Error(error.message);

    for (const member of data || []) {
      if (member.deleted_at || member.users?.deleted_at) continue;
      const stored = shareableAvatar(member.user_id, member.users?.avatar_url);
      if (stored) found.set(member.id, stored);
    }
  }
  return found;
}

/** Map of path -> signed URL, reusing URLs that still have at least half their life. */
async function signPaths(paths) {
  const now = Date.now();
  const urls = new Map();
  const missing = [];
  for (const path of new Set(paths)) {
    const hit = signedCache.get(path);
    if (hit && hit.until > now) urls.set(path, hit.url);
    else missing.push(path);
  }

  const signed = await generateDownloadUrls(missing, SIGNED_TTL_SECONDS);
  for (const [path, url] of signed) {
    if (!url) continue;
    urls.set(path, url);
    signedCache.delete(path);
    signedCache.set(path, { url, until: now + REUSE_MS });
    if (signedCache.size > MAX_CACHED) signedCache.delete(signedCache.keys().next().value);
  }
  return urls;
}

/** Map of memberId -> URL an <img> can load. Never throws. */
async function getMemberAvatars(workspaceId, memberIds) {
  try {
    const stored = await storedAvatars(workspaceId, memberIds);
    if (!stored.size) return new Map();

    const signed = await signPaths([...stored.values()].filter((v) => !isAllowedExternalUrl(v)));
    const result = new Map();
    for (const [memberId, value] of stored) {
      const url = isAllowedExternalUrl(value) ? value : signed.get(value);
      if (url) result.set(memberId, url);
    }
    return result;
  } catch (err) {
    logger.warn('Could not load member avatars', { workspaceId, error: err.message });
    return new Map();
  }
}

/**
 * Copies `rows`, adding picture URLs next to the member ids they hold.
 * `fields` maps an id key to the key to write: { contributor_id: 'contributor_avatar_url' }.
 * Every output key is present (null without a picture) so clients see one shape.
 */
async function withMemberAvatars(workspaceId, rows, fields) {
  const list = rows || [];
  const pairs = Object.entries(fields);
  if (!list.length) return list;

  const avatars = await getMemberAvatars(workspaceId, list.flatMap((row) => pairs.map(([idKey]) => row[idKey])));
  return list.map((row) => ({
    ...row,
    ...Object.fromEntries(pairs.map(([idKey, outKey]) => [outKey, avatars.get(row[idKey]) || null])),
  }));
}

/** Single-row form of withMemberAvatars. */
async function withMemberAvatar(workspaceId, row, fields) {
  if (!row) return row;
  return (await withMemberAvatars(workspaceId, [row], fields))[0];
}

module.exports = {
  getMemberAvatars, withMemberAvatars, withMemberAvatar, storedAvatars, shareableAvatar, isAllowedExternalUrl,
  _clearSignedCache: () => signedCache.clear(),
};
