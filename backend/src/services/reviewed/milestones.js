const { supabaseAdmin, read, unavailable } = require('./shared');
const { NotFoundError, ConflictError } = require('../../utils/errors');

const create = {
  async load() { return {}; },
  async apply({ workspaceId, callerId, parameters }) {
    const milestones = require('../milestone.service');
    const milestone = await milestones.createMilestone({ workspaceId, ...parameters, actorMemberId: callerId });
    return { target_id: milestone.id };
  },
};

const update = {
  async load({ workspaceId, ids }) {
    const milestone = await read(supabaseAdmin.from('milestones')
      .select('title, description, milestone_date, milestone_type, updated_at')
      .eq('id', ids.milestone_id).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
    if (!milestone) throw new NotFoundError('Milestone not found');
    return milestone;
  },
  async apply({ workspaceId, ids, view, parameters }) {
    const { data, error } = await supabaseAdmin.from('milestones')
      .update({ ...parameters, updated_at: new Date().toISOString() })
      .eq('id', ids.milestone_id).eq('workspace_id', workspaceId).eq('updated_at', view.updated_at).is('deleted_at', null)
      .select('id').maybeSingle();
    if (error) throw unavailable();
    if (!data) throw new ConflictError('The milestone changed since it was reviewed');
    return { target_id: data.id };
  },
};

module.exports = { create, update };
