// src/services/milestone.service.js
//
// The timeline merges two sources (completed events and milestones). Each source has
// its own keyset cursor "<date>|<id>", so rows sharing a date are never skipped. A
// bare date (no id) is still accepted and means "strictly before this date".

const { supabaseAdmin }      = require('../config/supabase');
const { NotFoundError, ConflictError } = require('../utils/errors');
const logger                 = require('../utils/logger');
const { generateUploadUrl, verifyUploadedFile, assertStoredFileName } = require('./storage.service');
const { withSignedPhotoUrls } = require('./milestone-photos.service');
const { withSignedFileUrls } = require('./storage.service');
const { invalidateDashboard } = require('./dashboard-cache.service');
const { withTimeout }        = require('../utils/withTimeout');

// Awaited so the next dashboard read is fresh, but bounded: with Redis down, commands
// queue until it returns, and a committed write must not hang on that. The 30s cache
// TTL covers a missed invalidation.
async function refreshDashboard(workspaceId) {
  try {
    await withTimeout(invalidateDashboard(workspaceId), 1000, 'dashboard invalidation');
  } catch (err) {
    logger.warn('Dashboard invalidation skipped', { workspaceId, error: err.message });
  }
}

// Never treat a failed query as "no data".
function assertNoError(error, operation, context) {
  if (!error) return;
  logger.error(`Milestone ${operation} failed`, { ...context, error: error.message });
  throw new Error(error.message);
}

// Newest first, with the id as tie-breaker so the order is total.
function keysetPage(query, column, cursor) {
  let q = query.order(column, { ascending: false }).order('id', { ascending: false });
  if (!cursor) return q;
  const [date, id] = cursor.split('|');
  if (!id) return q.lt(column, date);
  return q.or(`${column}.lt."${date}",and(${column}.eq."${date}",id.lt.${id})`);
}

const toContainerItem = (c) => ({ type: 'container_completed', date: c.completed_at,   title: c.name,  description: c.outcome_details, photos: c.outcome_files, reference_id: c.id, reference_type: 'container' });
const toMilestoneItem = (m) => ({ type: 'milestone',          date: m.milestone_date, title: m.title, description: m.description,     photos: m.photos,        reference_id: m.id, reference_type: 'milestone', milestone_type: m.milestone_type });

async function getTimeline({ workspaceId, limit, before, beforeContainer, beforeMilestone }) {
  const safeLimit = Math.min(100, parseInt(limit) || 50);

  const containerCursor = beforeContainer || before;
  const milestoneCursor = beforeMilestone || before;

  // Archived events stay in history if they were ever completed.
  const cQuery = keysetPage(
    supabaseAdmin
      .from('containers')
      .select('id, name, completed_at, outcome_details, outcome_files')
      .eq('workspace_id', workspaceId)
      .in('status', ['completed', 'archived'])
      .not('completed_at', 'is', null)
      .is('deleted_at', null),
    'completed_at', containerCursor,
  ).limit(safeLimit + 1);

  const mQuery = keysetPage(
    supabaseAdmin
      .from('milestones')
      .select('id, title, description, milestone_date, milestone_type, photos')
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null),
    'milestone_date', milestoneCursor,
  ).limit(safeLimit + 1);

  const [containerResult, milestoneResult] = await Promise.all([cQuery, mQuery]);
  assertNoError(containerResult.error, 'timeline completed-event query', { workspaceId });
  assertNoError(milestoneResult.error, 'timeline query', { workspaceId });

  const containerItems = (containerResult.data || []).map(toContainerItem);
  const milestoneItems = (milestoneResult.data || []).map(toMilestoneItem);

  // Merge without re-sorting either source, so each cursor matches the database order.
  const items = [];
  let c = 0;
  let m = 0;
  while (items.length < safeLimit && (c < containerItems.length || m < milestoneItems.length)) {
    const takeContainer = m >= milestoneItems.length
      || (c < containerItems.length && new Date(containerItems[c].date) >= new Date(milestoneItems[m].date));
    items.push(takeContainer ? containerItems[c++] : milestoneItems[m++]);
  }

  // A cursor only advances past items actually returned on this page.
  const cursorFor = (list, used, incoming) =>
    (used ? `${list[used - 1].date}|${list[used - 1].reference_id}` : incoming || null);

  const signed = await withSignedPhotoUrls(
    workspaceId,
    items.filter((i) => i.type === 'milestone').map((i) => ({ id: i.reference_id, photos: i.photos })),
  );
  const photosById = new Map(signed.map((s) => [s.id, s.photos]));

  const withLinks = await Promise.all(items.map(async (i) => (i.type === 'milestone'
    ? { ...i, photos: photosById.get(i.reference_id) }
    : { ...i, photos: await withSignedFileUrls(i.photos, { workspaceId, folder: `outcome/${i.reference_id}` }) })));

  return {
    items: withLinks,
    next_cursor: {
      before_container: cursorFor(containerItems, c, containerCursor),
      before_milestone: cursorFor(milestoneItems, m, milestoneCursor),
    },
    has_more: containerItems.length + milestoneItems.length > items.length,
  };
}

async function createMilestone({ workspaceId, title, milestone_date, description, milestone_type, actorMemberId }) {
  const { data: milestone, error } = await supabaseAdmin
    .from('milestones')
    .insert({ workspace_id: workspaceId, title, milestone_date, description: description || null, milestone_type, created_by: actorMemberId })
    .select()
    .single();

  assertNoError(error, 'create', { workspaceId });
  await refreshDashboard(workspaceId);
  return milestone;
}

// The only lookup of a single milestone: always scoped to the workspace and live rows.
async function findMilestone({ workspaceId, milestoneId }) {
  const { data: milestone, error } = await supabaseAdmin
    .from('milestones')
    .select('*')
    .eq('id', milestoneId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoError(error, 'lookup', { workspaceId, milestoneId });
  if (!milestone) throw new NotFoundError('Milestone not found');

  return milestone;
}

async function signOne(workspaceId, milestone) {
  const [signed] = await withSignedPhotoUrls(workspaceId, [milestone]);
  return signed;
}

async function getMilestone({ workspaceId, milestoneId }) {
  return signOne(workspaceId, await findMilestone({ workspaceId, milestoneId }));
}

const MILESTONE_UPDATE_ALLOWED_FIELDS = ['title', 'description', 'milestone_date', 'milestone_type'];

async function updateMilestone({ workspaceId, milestoneId, data }) {
  const updates = {};
  for (const f of MILESTONE_UPDATE_ALLOWED_FIELDS) { if (data[f] !== undefined) updates[f] = data[f]; }

  if (!Object.keys(updates).length) return getMilestone({ workspaceId, milestoneId });

  updates.updated_at = new Date().toISOString();

  const { data: milestone, error } = await supabaseAdmin
    .from('milestones').update(updates).eq('id', milestoneId).eq('workspace_id', workspaceId).is('deleted_at', null).select().maybeSingle();

  assertNoError(error, 'update', { workspaceId, milestoneId });
  if (!milestone) throw new NotFoundError('Milestone not found');

  await refreshDashboard(workspaceId);
  return signOne(workspaceId, milestone);
}

async function deleteMilestone({ workspaceId, milestoneId }) {
  const { data, error } = await supabaseAdmin
    .from('milestones')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', milestoneId)
    .eq('workspace_id', workspaceId)
    .is('deleted_at', null)
    .select('id, title')
    .maybeSingle();

  assertNoError(error, 'delete', { workspaceId, milestoneId });
  if (!data) throw new NotFoundError('Milestone not found');

  await refreshDashboard(workspaceId);
  return data;
}

async function getMilestonePhotoUploadUrl({ workspaceId, milestoneId, filename, contentType, fileSize }) {
  await findMilestone({ workspaceId, milestoneId });
  return generateUploadUrl({ workspaceId, folder: `milestones/${milestoneId}`, filename, contentType, fileSize, fileType: 'milestone_photo' });
}

const duplicatePhoto = () => new ConflictError('This photo is already attached to the milestone.');

async function confirmMilestonePhoto({ workspaceId, milestoneId, filePayload, actorMemberId }) {
  const milestone = await findMilestone({ workspaceId, milestoneId });

  assertStoredFileName(filePayload.file_path, `workspaces/${workspaceId}/milestones/${milestoneId}/`);

  // Checked before verification: verification deletes a mismatching object, which
  // must never happen to a file that is already attached. The database function
  // below is what actually guarantees uniqueness under concurrency.
  if (Array.isArray(milestone.photos) && milestone.photos.some((p) => p?.url === filePayload.file_path)) {
    throw duplicatePhoto();
  }

  // Verify the uploaded file's actual bytes match its declared content
  // type before trusting it as a milestone photo.
  await verifyUploadedFile(filePayload.file_path, filePayload.mime_type);

  const fileObject = { url: filePayload.file_path, name: filePayload.name, size: filePayload.size, mime_type: filePayload.mime_type, uploaded_by: actorMemberId, uploaded_at: new Date().toISOString() };

  const { data, error } = await supabaseAdmin.rpc('append_milestone_photo', {
    p_workspace_id: workspaceId,
    p_milestone_id: milestoneId,
    p_photo: fileObject,
  });

  assertNoError(error, 'photo append', { workspaceId, milestoneId });
  if (data?.status === 'duplicate') throw duplicatePhoto();
  if (data?.status !== 'ok') throw new NotFoundError('Milestone not found');

  await refreshDashboard(workspaceId);
  return signOne(workspaceId, data.milestone);
}

module.exports = {
  getTimeline,
  createMilestone,
  getMilestone,
  updateMilestone,
  deleteMilestone,
  getMilestonePhotoUploadUrl,
  confirmMilestonePhoto,
};
