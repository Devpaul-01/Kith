const { supabaseAdmin, read, readContainer } = require('./shared');
const { BusinessRuleError } = require('../../utils/errors');

async function load({ workspaceId, ids }) {
  const container = await readContainer({ workspaceId, containerId: ids.container_id });
  if (container.container_type !== 'event') throw new BusinessRuleError('Only event containers can be converted to recurring');
  if (!['active', 'completed'].includes(container.status)) throw new BusinessRuleError('Only an active or completed event can be converted');
  // Converting twice would create a second pool from the same event.
  const converted = await read(supabaseAdmin.from('containers').select('id')
    .eq('converted_from_id', ids.container_id).eq('workspace_id', workspaceId).is('deleted_at', null).limit(1));
  if (converted.length) throw new BusinessRuleError('This event has already been converted to a recurring pool');
  const participants = await read(supabaseAdmin.from('container_participants').select('id').eq('container_id', ids.container_id));
  return { name: container.name, status: container.status, participant_count: participants.length, updated_at: container.updated_at };
}

async function apply({ workspaceId, ids, parameters, callerId, actorCtx }) {
  const containers = require('../container.service');
  const { new_container: created } = await containers.convertToRecurring({ workspaceId, containerId: ids.container_id,
    data: parameters, actorMemberId: callerId, actorCtx });
  return { target_id: created.id };
}

module.exports = { load, apply };
