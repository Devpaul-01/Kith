// src/services/task_overdue.service.js
const { supabaseAdmin } = require('../config/supabase');
const notification      = require('./notification.service');
const logger             = require('../utils/logger');
const { selectAll }      = require('../utils/select-all');
const { todayInZone, addDays } = require('../utils/workspace-time');

// Ids per update request, to keep the query string within gateway limits.
const BATCH_SIZE = 100;

// Marks tasks whose due date has passed in their workspace's timezone.
// Returns the marked rows, each with the local date it was judged against.
async function markOverdueTasks(now) {
  const utcToday = now.toISOString().split('T')[0];
  // No timezone is more than a day ahead of UTC, so this covers every workspace.
  const horizon = addDays(utcToday, 1);

  const { data: candidates, error } = await selectAll(() => supabaseAdmin
    .from('container_tasks')
    .select('id, due_date, containers(workspaces(timezone))')
    .eq('status', 'pending')
    .lt('due_date', horizon)
    .is('deleted_at', null));
  if (error) throw new Error(error.message);

  const localDates = new Map();
  for (const task of candidates) {
    const today = todayInZone(task.containers?.workspaces?.timezone, now);
    if (task.due_date < today) localDates.set(task.id, today);
  }

  const ids = [...localDates.keys()];
  const marked = [];
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const { data, error: updateErr } = await supabaseAdmin
      .from('container_tasks')
      .update({ status: 'overdue' })
      .in('id', ids.slice(i, i + BATCH_SIZE))
      // Re-checked here: a task may have been completed or moved since the read.
      .eq('status', 'pending')
      .lt('due_date', horizon)
      .is('deleted_at', null)
      .select('id, container_id, title, assigned_to, due_date');
    if (updateErr) throw new Error(updateErr.message);
    marked.push(...(data || []).map((task) => ({ ...task, localToday: localDates.get(task.id) })));
  }
  return marked;
}

async function runTaskOverdueCheck() {
  const now = new Date();
  logger.info('Running task overdue check', { utcToday: now.toISOString().split('T')[0] });

  const tasks = await markOverdueTasks(now);

  for (const task of tasks) {
    const { data: container } = await supabaseAdmin
      .from('containers')
      .select('workspace_id')
      .eq('id', task.container_id)
      .maybeSingle();

    if (!container) continue;

    const recipients = task.assigned_to ? [task.assigned_to] : [];

    const { data: admins } = await supabaseAdmin
      .from('workspace_members')
      .select('id')
      .eq('workspace_id', container.workspace_id)
      .eq('role', 'admin')
      .eq('is_active', true);

    for (const a of (admins || [])) {
      if (!recipients.includes(a.id)) recipients.push(a.id);
    }

    try {
      await notification.send({
        type:          'task_overdue',
        workspaceId:   container.workspace_id,
        recipientIds:  recipients,
        // Points at the container: a task id alone can't be turned into a page URL.
        referenceType: 'container',
        referenceId:   task.container_id,
        variables:     { task_title: task.title, due_date: task.due_date },
        dedupKey:      `task-overdue:${task.id}:${task.localToday}`,
      });
    } catch (err) {
      logger.error('Task overdue check: failed to send notification', { taskId: task.id, error: err.message });
    }
  }

  logger.info('Task overdue check complete', { marked: tasks.length });
}

module.exports = { runTaskOverdueCheck };
