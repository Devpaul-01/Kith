const { z, uuid } = require('./fields');

module.exports = {
  name: 'restore_container',
  description: 'Propose restoring the deleted container chosen with select_target (admins). Takes no arguments.',
  args: z.object({}).strict(),
  ids: z.object({ container_id: uuid }).strict(),
  plan: (view) => ({ parameters: {}, after: { deleted_at: null }, summary: `Restore "${view.name}"` }),
  service: () => require('../../services/reviewed/restore-container'),
  targetType: 'container',
  prompt: 'If selected_action is for restore_container and the admin asks to bring that container back, call restore_container with no arguments.',
};
