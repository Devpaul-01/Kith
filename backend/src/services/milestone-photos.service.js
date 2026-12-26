// src/services/milestone-photos.service.js
//
// milestones.photos stores the durable storage PATH in `url`. Clients never get that
// path as a link: every read swaps it for a short-lived signed URL (15 minutes).
// Signed URLs are never written back to the database.

const { generateDownloadUrls } = require('./storage.service');
const logger = require('../utils/logger');

const isAbsoluteUrl = (value) => /^https?:\/\//i.test(value);

// Only sign objects that sit directly in this milestone's own folder, so a bad row
// can never be turned into access to another workspace's file.
function isSignablePath(value, prefix) {
  if (typeof value !== 'string' || !value.startsWith(prefix)) return false;
  const name = value.slice(prefix.length);
  return name.length > 0 && !name.includes('..') && !['/', '\\', '?', '#', '%'].some((ch) => name.includes(ch));
}

/**
 * @param {string} workspaceId
 * @param {Array<{ id: string, photos: unknown }>} milestones
 * @returns the same milestones with each photo's `url` replaced by a signed URL, or
 *   `url: null, unavailable: true` when that one file cannot be served.
 */
async function withSignedPhotoUrls(workspaceId, milestones) {
  const prefixOf = (m) => `workspaces/${workspaceId}/milestones/${m.id}/`;
  const photosOf = (m) => (Array.isArray(m.photos) ? m.photos : []);

  const paths = new Set();
  for (const m of milestones) {
    for (const photo of photosOf(m)) {
      if (isSignablePath(photo?.url, prefixOf(m))) paths.add(photo.url);
    }
  }

  // One batched call for the whole page. Callers include writes that have already
  // committed and history reads that do not depend on photos, so a Storage failure
  // marks the photos unavailable instead of failing the request.
  let signed = new Map();
  try {
    signed = await generateDownloadUrls([...paths]);
  } catch (err) {
    logger.error('Milestone photo signing failed', { workspaceId, error: err.message });
  }

  return milestones.map((m) => ({
    ...m,
    photos: photosOf(m).map((photo) => {
      // Rows that already hold an absolute URL are left as they are.
      if (typeof photo?.url === 'string' && isAbsoluteUrl(photo.url)) return photo;
      const url = signed.get(photo?.url) || null;
      if (url) return { ...photo, url };
      logger.warn('Milestone photo could not be signed', { workspaceId, milestoneId: m.id });
      return { ...photo, url: null, unavailable: true };
    }),
  }));
}

module.exports = { withSignedPhotoUrls };
