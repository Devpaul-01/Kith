const { z, uuid } = require('./fields');

module.exports = {
  name: 'confirm_pending_payments',
  description: 'Propose confirming all pending payments at once (up to 20) in the container chosen with select_target (admins). Takes no arguments.',
  args: z.object({}).strict(),
  ids: z.object({ container_id: uuid }).strict(),
  // Confirms money in bulk, so it needs the typed second step.
  tier: 4,
  plan: (view) => ({ parameters: {},
    after: { confirming: view.entries.length, total: view.total, currency: view.currency },
    summary: `Confirm ${view.entries.length} ${view.entries.length === 1 ? 'payment' : 'payments'} in ${view.container_name}` }),
  service: () => require('../../services/reviewed/pending-payments'),
  targetType: 'container',
  prompt: 'If selected_action is for confirm_pending_payments and the admin asks to confirm the pending payments there, call confirm_pending_payments with no arguments. Use confirm_ledger_entry for a single payment. The card lists every payment, including ones without proof; approval then needs the typed confirmation. Never claim they were confirmed before that.',
};
