// src/services/workspace.service.js
//
// All DB/RPC calls, field whitelisting, audit logging, and notification
// orchestration for workspace-level operations live here. Includes the
// explicit updateWorkspace() allowedFields whitelist as defense in depth.

const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError, ValidationError, BusinessRuleError } = require('../utils/errors');
const { generateUploadUrl, withSignedFileUrls, assertStoredFileName, verifyUploadedFile } = require('./storage.service');
const logger = require('../utils/logger');

// Bug fix: this previously imported services/audit_log.service.js (the
// paginated audit-log *read*/CSV-export module, which only exports
// getAuditLog/exportAuditLogCsv) but called audit.log(...) on it — a
// method that only exists on services/audit.service.js (the
// fire-and-forget audit *writer* used by every other service). Every
// call below would have thrown "audit.log is not a function" at
// runtime. Corrected to import the writer. This also means workspace
// mutations now correctly participate in dashboard-cache invalidation,
// since audit.service.js#log() invalidates the workspace's cached
// dashboard on every write (see services/dashboard-cache.service.js).
const audit        = require('./audit.service');
const notification  = require('./notification.service');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { invalidateWorkspace } = require('./membership-cache.service');
const { invalidateDashboard } = require('./dashboard-cache.service');

const avatarFolder = 'workspace-avatars';
const AVATAR_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** The bucket is private: swap the stored path for a link an <img> can load. */
async function withAvatarUrl(workspaceId, stored) {
  if (!stored || /^https?:\/\//i.test(stored)) return stored ?? null;
  const [file] = await withSignedFileUrls([{ path: stored }], { workspaceId, folder: avatarFolder });
  return file.url;
}

async function presentWorkspace(workspace) {
  if (!workspace?.avatar_url) return workspace;
  return { ...workspace, avatar_url: await withAvatarUrl(workspace.id, workspace.avatar_url) };
}

async function listWorkspacesForUser({ userId }) {
  const { data, error } = await supabaseAdmin
    .from('workspace_members')
    .select(`
      id, role, display_name, workspace_id,
      workspaces!workspace_members_workspace_id_fkey ( id, name, base_currency, avatar_url, visibility )
    `)
    .eq('user_id', userId)
    .eq('is_active', true)
    .is('deleted_at', null)
    .order('joined_at', { ascending: true });

  if (error) throw new Error(error.message);

  return Promise.all((data || []).map(async (m) => ({
    member_id:      m.id,
    role:           m.role,
    display_name:   m.display_name,
    workspace_id:   m.workspace_id,
    workspace_name: m.workspaces?.name         ?? null,
    base_currency:  m.workspaces?.base_currency ?? null,
    avatar_url:     await withAvatarUrl(m.workspace_id, m.workspaces?.avatar_url),
    visibility:     m.workspaces?.visibility    ?? null,
  })));
}

async function createWorkspace({ userId, name, base_currency, family_type, description, timezone }) {
  const { data: result, error } = await supabaseAdmin.rpc('create_workspace_with_admin', {
    p_name:          name,
    p_base_currency: base_currency,
    p_family_type:   family_type,
    p_description:   description || null,
    p_user_id:       userId,
  });

  if (error) throw new Error(error.message);

  // The create RPC predates workspace timezones; set it right after (best effort:
  // the workspace works on UTC until an admin sets it in settings).
  const newId = result?.workspace?.id ?? result?.id ?? result?.workspace_id;
  if (timezone && newId) {
    const { error: tzErr } = await supabaseAdmin.from('workspaces').update({ timezone }).eq('id', newId);
    if (tzErr) logger.warn('Could not set workspace timezone on creation', { workspaceId: newId, error: tzErr.message });
    else if (result?.workspace) result.workspace.timezone = timezone;
  }
  return result;
}

async function getWorkspaceById({ workspaceId }) {
  const { data, error } = await supabaseAdmin
    .from('workspaces').select('*').eq('id', workspaceId).is('deleted_at', null).maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Workspace not found');

  return presentWorkspace(data);
}

async function generateWorkspaceAvatarUploadUrl({ workspaceId, filename, contentType, fileSize }) {
  return generateUploadUrl({
    workspaceId,
    folder:      'workspace-avatars',
    filename,
    contentType,
    fileSize,
    fileType:    'workspace_avatar',
  });
}

// Explicit field whitelist as defense in depth.
const WORKSPACE_UPDATE_ALLOWED_FIELDS = [
  'name', 'base_currency', 'family_type', 'description', 'avatar_url', 'visibility', 'timezone',
];

async function updateWorkspace({ workspaceId, data, actorCtx }) {
  const updates = {};
  for (const field of WORKSPACE_UPDATE_ALLOWED_FIELDS) {
    if (data[field] !== undefined) updates[field] = data[field];
  }

  // Only a file uploaded into this workspace's own avatar folder may be saved.
  if (updates.avatar_url) {
    assertStoredFileName(updates.avatar_url, `workspaces/${workspaceId}/${avatarFolder}/`);
    const mime = AVATAR_MIME[updates.avatar_url.split('.').pop().toLowerCase()];
    if (!mime) throw new ValidationError('The picture must be a JPG, PNG or WebP image.', 'avatar_url');
    await verifyUploadedFile(updates.avatar_url, mime);
  }

  // The workspace currency is the only currency amounts are ever recorded in
  // (no conversion). Changing it after money exists would silently relabel
  // every historical amount (100 NGN would become 100 USD), so it is locked
  // once any ledger entry or contributor target exists.
  let currencyChanged = false;
  if (updates.base_currency !== undefined) {
    const { data: ws, error: wsErr } = await supabaseAdmin
      .from('workspaces').select('base_currency').eq('id', workspaceId).is('deleted_at', null).maybeSingle();
    if (wsErr) throw new Error(wsErr.message);
    if (!ws) throw new NotFoundError('Workspace not found');

    if (ws.base_currency === updates.base_currency) {
      delete updates.base_currency;
    } else {
      const { data: containerRows, error: cErr } = await supabaseAdmin
        .from('containers').select('id').eq('workspace_id', workspaceId);
      if (cErr) throw new Error(cErr.message);
      const containerIds = (containerRows || []).map((c) => c.id);

      const { count: entryCount, error: eErr } = await supabaseAdmin
        .from('ledger_entries').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
      const { count: targetCount, error: tErr } = containerIds.length
        ? await supabaseAdmin.from('contributor_targets').select('id', { count: 'exact', head: true }).in('container_id', containerIds)
        : { count: 0, error: null };
      if (eErr) throw new Error(eErr.message);
      if (tErr) throw new Error(tErr.message);
      if ((entryCount || 0) > 0 || (targetCount || 0) > 0) {
        throw new BusinessRuleError(
          `This workspace already has money recorded in ${ws.base_currency}, so its currency can no longer be changed. ` +
          'Create a new workspace if you need a different currency.'
        );
      }
      currencyChanged = true;
    }
  }

  if (!Object.keys(updates).length) {
    const { data: ws } = await supabaseAdmin.from('workspaces').select('*').eq('id', workspaceId).single();
    return presentWorkspace(ws);
  }

  updates.updated_at = new Date().toISOString();

  const { data: workspace, error } = await supabaseAdmin
    .from('workspaces').update(updates).eq('id', workspaceId).is('deleted_at', null).select().maybeSingle();

  if (error) throw new Error(error.message);
  if (!workspace) throw new NotFoundError('Workspace not found');

  // req.workspace (incl. baseCurrency) is served from the membership cache.
  if (currencyChanged || updates.timezone !== undefined) await invalidateWorkspace(workspaceId);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.WORKSPACE_SETTINGS_CHANGED, targetType: 'workspace', targetId: workspaceId, metadata: { fields: Object.keys(updates).filter((k) => k !== 'updated_at') } });

  return presentWorkspace(workspace);
}

// Bug fix: deleting a workspace previously only soft-deleted the row and
// wrote an audit entry — it never invalidated the per-user membership
// cache (services/membership-cache.service.js#invalidateWorkspace,
// which already existed and was exported but never actually called from
// anywhere) or the workspace's cached dashboard. A former member could
// keep passing requireMembership's cached check, and the dashboard could
// keep serving a stale payload, for up to TTL.MEMBERSHIP_CACHE_SECONDS /
// TTL.DASHBOARD_CACHE_SECONDS after deletion. Both are now cleared
// immediately (still fire-and-forget internally — see those modules —
// so this can't make workspace deletion slower or less reliable).
async function deleteWorkspace({ workspaceId, actorCtx }) {
  const now = new Date().toISOString();

  const { data, error } = await supabaseAdmin
    .from('workspaces').update({ deleted_at: now, updated_at: now }).eq('id', workspaceId).is('deleted_at', null).select('id').maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Workspace not found');

  await invalidateWorkspace(workspaceId);
  await invalidateDashboard(workspaceId);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.WORKSPACE_DELETED, targetType: 'workspace', targetId: workspaceId });
}

async function getSettings({ workspaceId }) {
  const { data, error } = await supabaseAdmin
    .from('workspace_settings').select('setting_key, setting_value').eq('workspace_id', workspaceId);

  if (error) throw new Error(error.message);

  const settings = {};
  for (const row of (data || [])) settings[row.setting_key] = row.setting_value;
  return settings;
}

async function updateSettings({ workspaceId, data, actorMemberId, actorCtx }) {
  const rows = Object.entries(data)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({
      workspace_id:  workspaceId,
      setting_key:   key,
      setting_value: value,
      updated_by:    actorMemberId,
      updated_at:    new Date().toISOString(),
    }));

  if (rows.length) {
    const { error } = await supabaseAdmin
      .from('workspace_settings')
      .upsert(rows, { onConflict: 'workspace_id,setting_key' });
    if (error) throw new Error(error.message);
  }

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.WORKSPACE_SETTINGS_CHANGED, targetType: 'workspace', targetId: workspaceId, metadata: { keys: Object.keys(data) } });

  return getSettings({ workspaceId });
}

const VALID_ANNOUNCE_ROLES = ['admin', 'member'];

async function announceToWorkspace({ workspaceId, title, body, target_role, actorCtx }) {
  let query = supabaseAdmin
    .from('workspace_members')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('is_active', true)
    .is('deleted_at', null);

  if (target_role) {
    if (!VALID_ANNOUNCE_ROLES.includes(target_role)) {
      throw new ValidationError(`target_role must be one of: ${VALID_ANNOUNCE_ROLES.join(', ')}`, 'target_role');
    }
    query = query.eq('role', target_role);
  }

  const { data: members, error } = await query;
  if (error) throw new Error(error.message);

  const recipientIds = (members || []).map((m) => m.id);
  if (!recipientIds.length) {
    return { sent_count: 0 };
  }

  await notification.send({
    type:          'admin_announcement',
    workspaceId,
    recipientIds,
    // notifications.reference_type only allows container, ledger_entry, dispute,
    // task, milestone and member. 'workspace' is not one of them, so passing it
    // made every insert fail (and be swallowed per recipient) while this
    // endpoint still reported success. The workspace is already stored in
    // notifications.workspace_id, so no reference is needed.
    referenceType: null,
    referenceId:   null,
    variables:     { title, body },
  });

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.WORKSPACE_ANNOUNCEMENT_SENT, targetType: 'workspace', targetId: workspaceId, metadata: { title, recipient_count: recipientIds.length, target_role: target_role || 'all' } });

  return { sent_count: recipientIds.length };
}

module.exports = {
  listWorkspacesForUser,
  createWorkspace,
  getWorkspaceById,
  generateWorkspaceAvatarUploadUrl,
  updateWorkspace,
  deleteWorkspace,
  getSettings,
  updateSettings,
  announceToWorkspace,
};
