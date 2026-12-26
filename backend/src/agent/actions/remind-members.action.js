const { z, uuid } = require('./fields');

module.exports = {
  name: 'remind_members',
  description: 'Propose reminding everyone who has not paid in the container chosen with select_target (admins). Takes no arguments.',
  args: z.object({}).strict(),
  ids: z.object({ container_id: uuid }).strict(),
  plan: (view) => ({ parameters: {}, after: { reminding: view.recipients.length },
    summary: `Remind ${view.recipients.length} unpaid in ${view.container_name}` }),
  service: () => require('../../services/reviewed/reminders'),
  targetType: 'container',
  prompt: 'If selected_action is for remind_members and the admin asks to remind the people who have not paid, call remind_members with no arguments.',
};
