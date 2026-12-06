// src/middleware/containerScope.js
//
// Guards every route under /v1/workspaces/:workspaceId/containers/:containerId/...
//
// Authorization elsewhere (requireMembership / requireAdmin) only proves the
// caller belongs to the workspace in the URL. Most container-scoped service
// functions (participants, ledger entries, tasks, cycles, exports) then look
// rows up by containerId alone, so without this check an admin of workspace A
// could read or change workspace B's data by putting B's container id under A's
// URL. Here the container must exist INSIDE the URL's workspace, or the request
// is a plain 404 (the same answer as for a container that doesn't exist, so
// the response doesn't confirm that another workspace's container id is real).
//
// Soft-deleted containers are deliberately not excluded: restore and the admin
// "include deleted" views operate on them.

const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError } = require('../utils/errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Express router.param handler for 'containerId'. */
async function requireContainerInWorkspace(req, res, next, id) {
  // A non-UUID can never match a row, and would reach Postgres as an invalid
  // uuid literal (22P02) and surface as a 500 instead of a 404.
  const workspaceId = req.params?.workspaceId;
  if (!UUID_RE.test(id) || !workspaceId) return next(new NotFoundError('Container not found'));

  try {
    const { data, error } = await supabaseAdmin
      .from('containers')
      .select('id')
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .maybeSingle();

    if (error) return next(new Error(error.message));
    if (!data) return next(new NotFoundError('Container not found'));
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { requireContainerInWorkspace };
