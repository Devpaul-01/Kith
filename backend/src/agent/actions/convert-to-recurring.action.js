const { z, uuid, text, date } = require('./fields');
const { ValidationError } = require('../../utils/errors');

module.exports = {
  name: 'convert_to_recurring',
  description: 'Propose a recurring pool based on the event chosen with select_target (admins). Needs how often and a start date; custom cadence also needs recurrence_days.',
  args: z.object({ recurrence_cadence: z.enum(['weekly', 'monthly', 'quarterly', 'yearly', 'custom']), recurrence_start: date,
    recurrence_end: date.optional(), recurrence_days: z.number().int().min(1).max(3650).optional(),
    carry_forward_unpaid: z.boolean().default(false), new_name: text(100, 2).optional() }).strict(),
  ids: z.object({ container_id: uuid }).strict(),
  plan(view, args) {
    if (args.recurrence_cadence === 'custom' && !args.recurrence_days) throw new ValidationError('A custom cadence needs the number of days');
    if (args.recurrence_end && args.recurrence_end <= args.recurrence_start) throw new ValidationError('The end date must be after the start date');
    return { parameters: args, after: { ...args, name: args.new_name ?? view.name },
      summary: `Make a ${args.recurrence_cadence} pool from "${view.name}"` };
  },
  service: () => require('../../services/reviewed/recurring'),
  targetType: 'container',
  prompt: 'If selected_action is for convert_to_recurring and the admin asks to make that event recurring, call convert_to_recurring. Ask for the cadence or start date (YYYY-MM-DD) if the user did not give them; never invent them.',
};
