const { z, uuid } = require('./fields');
const { ValidationError } = require('../../utils/errors');

module.exports = {
  name: 'add_participants_from_group',
  description: 'Propose adding a whole group to the container chosen with select_target (admins). Set money_enabled or tasks_enabled only when the user asks for that tracking.',
  args: z.object({ money_enabled: z.boolean().default(false), tasks_enabled: z.boolean().default(false) }).strict(),
  ids: z.object({ container_id: uuid, group_id: uuid }).strict(),
  plan(view, args) {
    if (args.money_enabled && !view.enable_money) throw new ValidationError('This container does not track money');
    if (args.tasks_enabled && !view.enable_tasks) throw new ValidationError('This container does not track tasks');
    return { parameters: args, after: { adding: view.to_add.length },
      summary: `Add ${view.to_add.length} from "${view.group_name}" to ${view.container_name}` };
  },
  service: () => require('../../services/reviewed/group-participants'),
  targetType: 'container',
  prompt: 'If selected_action is for add_participants_from_group and the admin asks to add that group, call add_participants_from_group.',
};
