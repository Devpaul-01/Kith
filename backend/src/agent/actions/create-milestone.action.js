const { z, text, date } = require('./fields');

const types = z.enum(['birth', 'graduation', 'wedding', 'death', 'migration', 'achievement', 'custom']);

module.exports = {
  name: 'create_milestone',
  description: 'Propose a new family or team milestone (admins): title, date (YYYY-MM-DD), optional description and type. Photos are added in the app.',
  args: z.object({ title: text(200), milestone_date: date, description: text(2000).optional(), milestone_type: types.default('custom') }).strict(),
  plan: (_view, args) => ({ parameters: args, after: args, summary: `Add the milestone "${args.title}"` }),
  service: () => require('../../services/reviewed/milestones').create,
  targetType: 'milestone',
  prompt: 'When an admin asks to add a milestone, call create_milestone. The date must be an explicit YYYY-MM-DD the user gave; ask when it is relative or missing.',
  types,
};
