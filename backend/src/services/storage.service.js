// src/services/storage.service.js
const { supabase } = require('../config/supabase');
const { BusinessRuleError, ValidationError } = require('../utils/errors');
const { MAX_SIZES, ALLOWED_TYPES } = require('../constants/file-types');
const logger = require('../utils/logger');

const BUCKET = process.env.STORAGE_BUCKET_NAME || 'kith-files';

// validateUpload() below only ever checks CLIENT-DECLARED
// content_type/file_size before issuing a signed direct-to-storage upload
// URL — nothing re-validates the actual uploaded bytes afterward. A client
// could declare "image/jpeg" and upload anything (e.g. an HTML file with
// an embedded script, served back with an image content-type). Every
// upload flow in this app (ledger proofs, task proofs, milestone photos)
// already has a "confirm" step that runs strictly AFTER the file lands in
// storage — verifyUploadedFile() hooks into exactly that step, so no
// Supabase Storage webhook or extra infrastructure is required.
//
// Set FILE_VERIFICATION_ENABLED=false to disable if this proves too costly
// at scale (it downloads the full file to check its signature bytes) —
// defaults to enabled since this is a security control, not a convenience
// feature.
const FILE_VERIFICATION_ENABLED = process.env.FILE_VERIFICATION_ENABLED !== 'false';

// First-N-bytes signatures for the file types this app actually accepts
// (see ALLOWED_TYPES below). Types not listed here are skipped rather than
// rejected, since we don't have a signature to check them against.
const MAGIC_BYTES = {
  'image/jpeg': [[0xFF, 0xD8, 0xFF]],
  'image/png':  [[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]],
  'image/gif':  [[0x47, 0x49, 0x46, 0x38]], // "GIF8"
  'application/pdf': [[0x25, 0x50, 0x44, 0x46]], // "%PDF"
  // WEBP: RIFF....WEBP — the "WEBP" marker sits at byte offset 8, not 0,
  // so this one gets a dedicated check below rather than a simple prefix.
};

function matchesMagicBytes(buffer, contentType) {
  if (contentType === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.slice(0, 4).toString('ascii') === 'RIFF' &&
      buffer.slice(8, 12).toString('ascii') === 'WEBP'
    );
  }
  const signatures = MAGIC_BYTES[contentType];
  if (!signatures) return false; // fail closed: every allowed type has a signature above
  return signatures.some((sig) => sig.every((byte, i) => buffer[i] === byte));
}

/**
 * Downloads the uploaded file and checks its actual byte signature against
 * the content_type that was declared (and validated) at upload-URL
 * generation time. Throws BusinessRuleError on mismatch. Call this from
 * the "confirm" step of any upload flow, after the client reports the
 * upload as complete but before treating the file as trusted (e.g. before
 * attaching it to a ledger entry, task, or milestone).
 */
async function verifyUploadedFile(filePath, declaredContentType) {
  if (!FILE_VERIFICATION_ENABLED) return true;

  try {
    const { data, error } = await supabase.storage.from(BUCKET).download(filePath);
    if (error) {
      // If we can't even download the file we just uploaded, something is
      // wrong enough to fail closed rather than silently trust it.
      throw new Error(error.message);
    }

    const buffer = Buffer.from(await data.arrayBuffer());

    if (!matchesMagicBytes(buffer, declaredContentType)) {
      // Don't leave the rejected object sitting in the bucket.
      try { await supabase.storage.from(BUCKET).remove([filePath]); } catch { /* best effort */ }
      throw new BusinessRuleError(
        `Uploaded file does not match its declared type (${declaredContentType}). The file may be corrupted, mislabeled, or not actually an image/PDF.`
      );
    }

    return true;
  } catch (err) {
    if (err instanceof BusinessRuleError) throw err;
    logger.error('File verification failed unexpectedly', { filePath, declaredContentType, error: err.message });
    throw new BusinessRuleError('Could not verify the uploaded file. Please try uploading again.');
  }
}

/**
 * The confirm step receives a client-supplied file_path. Require it to sit under the
 * exact folder generateUploadUrl issued for THIS record, so a caller can't attach a
 * file from another workspace or record.
 */
function assertUploadPath(filePath, expectedPrefix) {
  if (typeof filePath !== 'string' || !filePath.startsWith(expectedPrefix) || filePath.includes('..')) {
    throw new BusinessRuleError('Invalid file path for this record.');
  }
}

/**
 * Base of the public object URLs for this bucket, e.g.
 *   https://<project>.supabase.co/storage/v1/object/public/kith-files
 * Built from the backend's own SUPABASE_URL, never from client input.
 */
function publicObjectBase() {
  const raw = process.env.SUPABASE_URL;
  if (!raw) throw new Error('SUPABASE_URL is not configured');
  return `${raw.replace(/\/+$/, '')}/storage/v1/object/public/${BUCKET}`;
}

// One path segment as produced by generateUploadUrl: letters, digits, dot, dash, underscore.
const FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// exactly one safe segment: no slashes, no "..", no encoded or odd characters
function isSafeFileName(name) {
  return FILE_NAME_RE.test(name) && !name.includes('..');
}

/**
 * Stricter form of assertUploadPath for confirm steps: the path must be exactly
 * "<prefix><file name>.<extension>", the shape generateUploadUrl issues.
 */
function assertStoredFileName(filePath, expectedPrefix) {
  assertUploadPath(filePath, expectedPrefix);
  const name = filePath.slice(expectedPrefix.length);
  if (!isSafeFileName(name) || !/\.[A-Za-z0-9]{1,10}$/.test(name)) {
    throw new ValidationError('Invalid file path', 'file_path');
  }
}

/**
 * Signed download URLs for many objects in one call. Returns a Map of path -> URL
 * (null when Storage cannot sign that one object, e.g. it no longer exists).
 * Throws if the request as a whole fails.
 */
async function generateDownloadUrls(filePaths, expiresIn = 900) {
  const urls = new Map();
  if (!filePaths.length) return urls;

  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(filePaths, expiresIn);
  if (error) throw new Error(`Storage error: ${error.message}`);

  data.forEach((row, i) => urls.set(filePaths[i], row.error ? null : row.signedUrl));
  return urls;
}

/**
 * The bucket is private, so a stored /object/public/ link never loads. Swaps each
 * file's `url` for a short-lived signed one. Only files sitting directly in the given
 * folder are signed; anything else comes back with `url: null`. A Storage failure also
 * gives null rather than failing the whole request.
 */
async function withSignedFileUrls(files, { workspaceId, folder }) {
  if (!Array.isArray(files) || !files.length) return files;
  const prefix = `workspaces/${workspaceId}/${folder}/`;

  // Older rows hold only a URL, so fall back to the object path inside it.
  const paths = files.map((file) => {
    const path = file?.path || String(file?.url || '').split(`/object/public/${BUCKET}/`)[1];
    return typeof path === 'string' && path.startsWith(prefix) && isSafeFileName(path.slice(prefix.length)) ? path : null;
  });

  let signed = new Map();
  try {
    signed = await generateDownloadUrls([...new Set(paths.filter(Boolean))]);
  } catch (err) {
    logger.error('File signing failed', { workspaceId, folder, error: err.message });
  }

  return files.map((file, i) => ({
    ...file,
    ...(paths[i] && { path: paths[i] }),
    url: signed.get(paths[i]) || null,
  }));
}

/**
 * Turns a client-supplied file reference into a TRUSTED { path, url }, or throws a 400.
 *
 * Why this exists: clients used to POST the final file URL, and the API stored whatever
 * it was given (a `javascript:` URL, a tracking-pixel host, a path into another
 * workspace's folder). Now only the storage PATH is believed, and only when it sits in
 * the exact folder generateUploadUrl issues for this workspace and record. The stored
 * URL is rebuilt server-side from that path, so a client can never choose the scheme or
 * the host.
 *
 * Accepts either `path` (preferred) or, for older clients that only send `url`, a URL
 * on this project's own public storage origin from which the path is extracted.
 */
function resolveStoredFile({ url, path }, { workspaceId, folder }) {
  const prefix = `workspaces/${workspaceId}/${folder}/`;
  let objectPath = path;

  if (objectPath === undefined || objectPath === null || objectPath === '') {
    if (typeof url !== 'string') throw new ValidationError('A file path is required', 'path');
    const base = `${publicObjectBase()}/`;
    if (!url.startsWith(base)) throw new ValidationError('File URL is not a URL of this app\'s storage', 'url');
    objectPath = url.slice(base.length);
  }

  if (typeof objectPath !== 'string' || !objectPath.startsWith(prefix)) {
    throw new ValidationError('File does not belong to this record', 'path');
  }
  const name = objectPath.slice(prefix.length);
  if (!isSafeFileName(name)) throw new ValidationError('Invalid file path', 'path');

  return { path: objectPath, url: `${publicObjectBase()}/${objectPath}` };
}

// ── Avatars ───────────────────────────────────────────────────────
// users.avatar_url holds a storage PATH (or an https URL from Google sign-in).
// Clients are handed a signed URL, which works for public and private buckets.

const AVATAR_URL_TTL_SECONDS = 24 * 60 * 60;
// Unreferenced uploads younger than this may still be awaiting their PATCH.
const AVATAR_ORPHAN_GRACE_MS = 60 * 60 * 1000;

const avatarFolder = (userId) => `users/${userId}/avatars`;

function isOwnAvatarPath(userId, filePath) {
  const prefix = `${avatarFolder(userId)}/`;
  if (typeof filePath !== 'string' || !filePath.startsWith(prefix)) return false;
  const name = filePath.slice(prefix.length);
  return isSafeFileName(name);
}

/** Stored value → something an <img> can load, or null. Never signs another user's path. */
async function resolveAvatarUrl(userId, stored) {
  if (!stored) return null;
  if (/^https?:\/\//i.test(stored)) return stored;
  if (!isOwnAvatarPath(userId, stored)) return null;
  try {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(stored, AVATAR_URL_TTL_SECONDS);
    if (error) throw new Error(error.message);
    return data.signedUrl;
  } catch (err) {
    // A missing picture must never break sign-in or the profile page.
    logger.warn('Could not sign avatar URL', { userId, error: err.message });
    return null;
  }
}

/**
 * The bytes of a stored picture, typed by their signature rather than the file name.
 * Null when the object is missing or is not an allowed image.
 */
async function downloadAvatarImage(filePath) {
  const { data, error } = await supabase.storage.from(BUCKET).download(filePath);
  if (error || !data) return null;
  const buffer = Buffer.from(await data.arrayBuffer());
  const contentType = ALLOWED_TYPES.avatar.find((type) => matchesMagicBytes(buffer, type));
  return contentType ? { buffer, contentType } : null;
}

/** Confirms the caller's upload exists and really is an allowed image. */
async function verifyAvatarUpload(userId, filePath) {
  if (!isOwnAvatarPath(userId, filePath)) {
    throw new ValidationError('Invalid photo path. Please upload the photo again.', 'avatar_url');
  }
  const unreadable = () => new ValidationError('We could not read the uploaded photo. Please upload it again.', 'avatar_url');

  if (!FILE_VERIFICATION_ENABLED) {
    const { error } = await supabase.storage.from(BUCKET).createSignedUrl(filePath, 60);
    if (error) throw unreadable();
    return;
  }

  const { data, error } = await supabase.storage.from(BUCKET).download(filePath);
  if (error) throw unreadable();
  const buffer = Buffer.from(await data.arrayBuffer());
  const isImage = ALLOWED_TYPES.avatar.some((type) => matchesMagicBytes(buffer, type));
  if (!isImage || buffer.length > MAX_SIZES.avatar) {
    await deleteFile(filePath).catch(() => {});
    throw new ValidationError('The photo must be a JPG, PNG or WebP image of 5MB or less.', 'avatar_url');
  }
}

/**
 * Best effort, after a new avatar is saved: remove the one it replaced, plus
 * older uploads that were never saved. Only ever touches the caller's folder.
 */
async function removeStaleAvatars(userId, { keep, previous }) {
  try {
    const folder = avatarFolder(userId);
    const stale = new Set();
    if (isOwnAvatarPath(userId, previous)) stale.add(previous);

    const { data } = await supabase.storage.from(BUCKET).list(folder, { limit: 100 });
    for (const { name } of data || []) {
      const uploadedAt = Number.parseInt(name, 10); // names start with Date.now()
      if (uploadedAt && Date.now() - uploadedAt > AVATAR_ORPHAN_GRACE_MS) stale.add(`${folder}/${name}`);
    }
    stale.delete(keep);
    if (!stale.size) return;

    const { error } = await supabase.storage.from(BUCKET).remove([...stale]);
    if (error) throw new Error(error.message);
  } catch (err) {
    logger.warn('Could not remove old avatar files', { userId, error: err.message });
  }
}

function validateUpload(fileType, contentType, fileSize) {
  const maxSize = MAX_SIZES[fileType];
  const allowedTypes = ALLOWED_TYPES[fileType];

  if (!maxSize) throw new BusinessRuleError(`Unknown file type: ${fileType}`);

  if (fileSize > maxSize) {
    throw new BusinessRuleError(
      `File too large. Maximum size for ${fileType}: ${maxSize / 1024 / 1024}MB`
    );
  }

  // Exact match only. A blanket image/* rule would admit types like image/svg+xml.
  const isAllowedType = allowedTypes.includes(contentType);

  if (!isAllowedType) {
    throw new BusinessRuleError(`File type "${contentType}" is not allowed for ${fileType}`);
  }
}

/**
 * Generate a signed upload URL for Supabase Storage.
 *
 * Path resolution:
 *   workspaceId provided → workspaces/{workspaceId}/{folder}/{filename}
 *   userId provided only → users/{userId}/{folder}/{filename}
 *
 * Always pass either workspaceId or userId. Both is fine (workspaceId takes precedence).
 */
async function generateUploadUrl({
  workspaceId,
  userId,
  folder,
  filename,
  contentType,
  fileSize,
  fileType,
}) {
  validateUpload(fileType, contentType, fileSize);

  // The extension ends up inside the object path, and file references are later
  // validated against a strict path pattern, so keep it to plain alphanumerics.
  const ext = (filename.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'bin';
  const safeFilename = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

  // Determine base path
  let basePath;
  if (workspaceId) {
    basePath = `workspaces/${workspaceId}`;
  } else if (userId) {
    basePath = `users/${userId}`;
  } else {
    throw new BusinessRuleError('Either workspaceId or userId is required for file upload');
  }

  const filePath = `${basePath}/${folder}/${safeFilename}`;

  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUploadUrl(filePath, { upsert: false });

  if (error) throw new Error(`Storage error: ${error.message}`);

  return {
    upload_url: data.signedUrl,
    file_path:  filePath,
    expires_in: 300,
  };
}

/**
 * Generate a signed download URL (15-minute default expiry).
 */
async function generateDownloadUrl(filePath, expiresIn = 900) {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(filePath, expiresIn);

  if (error) throw new Error(`Storage error: ${error.message}`);
  return { download_url: data.signedUrl, expires_in: expiresIn };
}

/**
 * Permanently delete a file from storage.
 */
async function deleteFile(filePath) {
  const { error } = await supabase.storage.from(BUCKET).remove([filePath]);
  if (error) throw new Error(`Storage delete error: ${error.message}`);
}

module.exports = {
  generateUploadUrl, generateDownloadUrl, generateDownloadUrls, deleteFile,
  validateUpload, withSignedFileUrls, verifyUploadedFile, assertUploadPath, assertStoredFileName, resolveStoredFile,
  isOwnAvatarPath, downloadAvatarImage, resolveAvatarUrl, verifyAvatarUpload, removeStaleAvatars,
};
