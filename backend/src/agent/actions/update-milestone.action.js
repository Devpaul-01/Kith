const { z, uuid, text, date, changesOnly } = require('./fields');
const { types } = require('./create-milestone.action');

module.exports = {
  name: 'update_milestone',
  description: 'Propose changes to the milestone chosen with select_target (admins). Send only what changes; null clears the description.',
  args: z.object({ title: text(200).optional(), milestone_date: date.optional(), description: text(2000).nullable().optional(),
    milestone_type: types.optional() }).strict(),
  ids: z.object({ milestone_id: uuid }).strict(),
  plan(view, args) {
    const parameters = changesOnly(view, args);
    return { parameters, after: { ...view, ...parameters }, summary: `Edit the milestone "${view.title}"` };
  },
  service: () => require('../../services/reviewed/milestones').update,
  targetType: 'milestone',
  prompt: 'If selected_action is for update_milestone and the admin asks to change that milestone, call update_milestone with only the changed fields.',
};
