const { z, uuid } = require('./fields');

module.exports = {
  name: 'create_public_link',
  description: 'Propose a public share link for the container chosen with select_target (admins). Takes no arguments. The link is shown once to the admin, never to you.',
  args: z.object({}).strict(),
  ids: z.object({ container_id: uuid }).strict(),
  plan: (view) => ({ parameters: {}, after: { has_link: true },
    summary: `${view.has_link ? 'Replace the public link' : 'Create a public link'} for "${view.name}"` }),
  service: () => require('../../services/reviewed/public-link'),
  targetType: 'container',
  prompt: 'If selected_action is for create_public_link and the admin asks for a public or shareable link, call create_public_link with no arguments. Never write, guess or repeat a link yourself.',
};
