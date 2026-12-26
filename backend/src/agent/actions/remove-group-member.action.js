const { z, uuid } = require('./fields');

module.exports = {
  name: 'remove_group_member',
  description: 'Propose removing one person from the group chosen with select_target (admins). Takes no arguments; they stay in the workspace.',
  args: z.object({}).strict(),
  ids: z.object({ group_id: uuid, member_id: uuid }).strict(),
  plan: (view) => ({ parameters: {}, after: { member_count: view.member_count - 1 },
    summary: `Remove ${view.member_name} from "${view.group_name}"` }),
  service: () => require('../../services/reviewed/group-removal'),
  targetType: 'group',
  prompt: 'If selected_action is for remove_group_member and the admin asks to take that person out of the group, call remove_group_member with no arguments.',
};
