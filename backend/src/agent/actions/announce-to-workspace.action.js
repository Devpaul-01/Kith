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
  prompt: "Drafting: when an admin asks for a draft announcement or reminder message, read the real container, date and contribution facts with tools first, then write the draft as ordinary reply text using only those facts; say what is missing instead of inventing it. Do not call announce_to_workspace for a draft. Revise in chat as asked. Call announce_to_workspace only when the admin asks to send or announce, with the latest agreed wording. Payment reminders sent by remind_members have fixed wording: a drafted reminder is text for the admin to copy, so say so. Never claim anything was sent before approval.",
};
