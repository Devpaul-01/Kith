const { supabaseAdmin, read } = require('./shared');
const { NotFoundError, ConflictError } = require('../../utils/errors');

const COLUMNS = 'id, name, container_type, status, deleted_at';
const deleted = (workspaceId) => supabaseAdmin.from('containers').select(COLUMNS)
  .eq('workspace_id', workspaceId).not('deleted_at', 'is', null);

async function load({ workspaceId, ids }) {
  const container = await read(deleted(workspaceId).eq('id', ids.container_id).maybeSingle());
  if (!container) throw new NotFoundError('No deleted container matches');
  return { name: container.name, container_type: container.container_type, status: container.status, deleted_at: container.deleted_at };
}

/** Only deleted containers are searched, so a live one is never offered for restoring. */
async function searchDeleted({ workspaceId }) {
  return (await read(deleted(workspaceId).order('deleted_at', { ascending: false }).limit(100))) || [];
}

async function apply({ workspaceId, ids, actorCtx }) {
  const containers = require('../container.service');
  try {
    await containers.restoreContainer({ workspaceId, containerId: ids.container_id, actorCtx });
  } catch (err) {
    if (err.code === 'NOT_FOUND') throw new ConflictError('The container is no longer deleted');
    throw err;
  }
  return { target_id: ids.container_id };
}

module.exports = { load, apply, searchDeleted };
