const { supabaseAdmin, readContainer, unavailable } = require('./shared');
const { generatePublicToken } = require('../../utils/crypto');
const { ConflictError } = require('../../utils/errors');

// The token itself is a bearer secret, so only whether one exists is reviewed.
async function load({ workspaceId, ids }) {
  const container = await readContainer({ workspaceId, containerId: ids.container_id });
  return { name: container.name, has_link: Boolean(container.public_token),
    show_names: Boolean(container.public_show_names), updated_at: container.updated_at };
}

async function apply({ workspaceId, ids, view }) {
  const token = generatePublicToken();
  const { data, error } = await supabaseAdmin.from('containers')
    .update({ public_token: token, updated_at: new Date().toISOString() })
    .eq('id', ids.container_id).eq('workspace_id', workspaceId).eq('updated_at', view.updated_at).is('deleted_at', null)
    .select('id').maybeSingle();
  if (error) throw unavailable();
  if (!data) throw new ConflictError('The container changed since it was reviewed');
  return { target_id: data.id, oneTime: { public_url: `${process.env.FRONTEND_URL}/event/${token}`, shown_once: true } };
}

module.exports = { load, apply };
