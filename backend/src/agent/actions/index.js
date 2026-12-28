// Admin actions that share one reviewed-proposal path. Each descriptor declares its
// arguments, the record IDs that pick its target, a pure `plan` and a domain service
// with `load` (fresh server read) and `apply` (guarded write).
const actions = [
  require('./update-task-details.action'),
  require('./create-milestone.action'),
  require('./update-milestone.action'),
  require('./restore-container.action'),
  require('./create-public-link.action'),
  require('./add-participants-from-group.action'),
  require('./announce-to-workspace.action'),
  require('./remind-members.action'),
  require('./remove-group-member.action'),
  require('./convert-to-recurring.action'),
  require('./confirm-pending-payments.action'),
];

const byName = new Map(actions.map((action) => [action.name, action]));

module.exports = { actions, byName, ACTION_NAMES: Object.freeze(actions.map((action) => action.name)) };
