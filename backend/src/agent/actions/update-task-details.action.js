const { z, uuid, text, date, changesOnly } = require('./fields');

module.exports = {
  name: 'update_task_details',
  description: "Propose a new title, description or due date for the task chosen with select_target (admins). Send only what the user asked to change; null clears the description or due date. Never for status or assignee.",
  args: z.object({ title: text(200).optional(), description: text(2000).nullable().optional(), due_date: date.nullable().optional() }).strict(),
  ids: z.object({ container_id: uuid, task_id: uuid }).strict(),
  plan(view, args) {
    const parameters = changesOnly(view, args);
    return { parameters, after: { ...view, ...parameters }, summary: `Edit task "${view.title}" in ${view.container_name}` };
  },
  service: () => require('../../services/reviewed/task-details'),
  targetType: 'task',
  prompt: 'If selected_action is for update_task_details and the admin asks to rename that task or change its description or due date, call update_task_details with only those fields. A due date must be an explicit YYYY-MM-DD date; ask when it is relative or unclear.',
};
