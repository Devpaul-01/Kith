const { supabaseAdmin, read, readContainer, unavailable } = require('./shared');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../utils/errors');

async function load({ workspaceId, ids }) {
  const container = await readContainer({ workspaceId, containerId: ids.container_id });
  if (!container.enable_tasks || container.status !== 'active') {
    throw new BusinessRuleError('Tasks can only be edited in an active container with tasks enabled');
  }
  const task = await read(supabaseAdmin.from('container_tasks')
    .select('id, title, description, due_date, status, updated_at')
    .eq('id', ids.task_id).eq('container_id', ids.container_id).is('deleted_at', null).maybeSingle());
  if (!task) throw new NotFoundError('Task not found');
  return { container_name: container.name, title: task.title, description: task.description, due_date: task.due_date,
    status: task.status, updated_at: task.updated_at };
}

/** One conditional update of the reviewed task version. Assignee and status have their own tools. */
async function apply({ ids, view, parameters }) {
  const { data, error } = await supabaseAdmin.from('container_tasks')
    .update({ ...parameters, updated_at: new Date().toISOString() })
    .eq('id', ids.task_id).eq('container_id', ids.container_id).eq('updated_at', view.updated_at).is('deleted_at', null)
    .select('id').maybeSingle();
  if (error) throw unavailable();
  if (!data) throw new ConflictError('The task changed since it was reviewed');
  return { target_id: data.id };
}

module.exports = { load, apply };
