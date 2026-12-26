// Shared reads for the assistant's reviewed actions. Every read is scoped to the
// caller's workspace, and a failed read is never treated as "nothing there".
const { supabaseAdmin } = require('../../config/supabase');
const { AppError, NotFoundError, ForbiddenError } = require('../../utils/errors');

const unavailable = () => new AppError('Workspace information is unavailable. Please try again.', 503, 'REVIEWED_ACTION_UNAVAILABLE');

async function read(query) {
  let response;
  try { response = await query; } catch { throw unavailable(); }
  if (!response || response.error || !Object.hasOwn(response, 'data')) throw unavailable();
  return response.data;
}

/** The caller must still be an active, non-proxy admin when the action is prepared and again when it runs. */
async function assertAdmin({ workspaceId, callerId, userId }) {
  const actor = await read(supabaseAdmin.from('workspace_members').select('id')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actor) throw new ForbiddenError('Active workspace admin membership required');
}

async function readContainer({ workspaceId, containerId }) {
  const container = await read(supabaseAdmin.from('containers')
    .select('id, name, container_type, status, enable_money, enable_tasks, public_token, public_show_names, updated_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!container) throw new NotFoundError('Container not found');
  return container;
}

module.exports = { supabaseAdmin, read, unavailable, assertAdmin, readContainer };
