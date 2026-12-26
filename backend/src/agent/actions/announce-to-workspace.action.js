const { z, text } = require('./fields');
const { ValidationError } = require('../../utils/errors');

module.exports = {
  name: 'announce_to_workspace',
  description: 'Propose an announcement sent to everyone, or only admins or members (admins). Nothing is sent until the card with the exact text is approved.',
  args: z.object({ title: text(200), body: text(2000), target_role: z.enum(['admin', 'member']).optional() }).strict(),
  plan(view, args) {
    const count = view.recipients[args.target_role ?? 'all'];
    if (!count) throw new ValidationError('There is nobody in that audience');
    return { parameters: args, after: { recipient_count: count, audience: args.target_role ?? 'all', title: args.title, body: args.body },
      summary: `Send an announcement to ${count} ${count === 1 ? 'person' : 'people'}` };
  },
  service: () => require('../../services/reviewed/announcement'),
  targetType: 'workspace',
  prompt: "When an admin asks to announce something to the workspace, call announce_to_workspace. Keep the user's wording and facts; ask if it is unclear what to say. Never claim it was sent before approval.",
};
