// Progress labels shown while a turn runs. They are written here, never by the
// model, and never include tool arguments, results or record names.
const READ_LABELS = Object.freeze({
  get_my_context: 'Checking your workspace',
  get_dashboard: 'Reading your dashboard',
  get_attention_items: 'Checking what needs you',
  find_member: 'Looking up members',
  list_members: 'Looking up members',
  get_member: 'Looking up members',
  get_member_engagement: 'Reviewing member activity',
  list_invites: 'Checking invites',
  find_container: 'Looking up containers',
  list_containers: 'Looking up containers',
  get_container: 'Looking up containers',
  get_container_summary: 'Summarizing a container',
  list_participants: 'Checking participants',
  list_cycles: 'Checking cycles',
  get_cycle_targets: 'Checking contribution targets',
  get_target_history: 'Checking contribution targets',
  find_tasks: 'Looking up tasks',
  list_tasks: 'Looking up tasks',
  list_my_tasks: 'Looking up your tasks',
  get_task: 'Looking up tasks',
  get_overdue_summary: 'Checking overdue items',
  find_ledger_entries: 'Reading the ledger',
  list_ledger_entries: 'Reading the ledger',
  get_ledger_entry: 'Reading the ledger',
  get_ledger_summary: 'Summarizing the ledger',
  get_contribution_report: 'Summarizing contributions',
  get_member_contribution_summary: 'Summarizing contributions',
  find_disputes: 'Looking up disputes',
  list_disputes: 'Looking up disputes',
  get_dispute: 'Looking up disputes',
  find_group: 'Looking up groups',
  list_groups: 'Looking up groups',
  get_group: 'Looking up groups',
  list_notifications: 'Checking notifications',
  get_unread_count: 'Checking notifications',
  get_timeline: 'Reading recent activity',
  get_milestone: 'Checking milestones',
  get_audit_log: 'Reading the audit log',
});

const STEP_KINDS = Object.freeze(['read', 'target', 'proposal']);

function stepLabel(kind, toolName) {
  if (kind === 'target') return 'Finding the item you mean';
  if (kind === 'proposal') return 'Preparing an approval card';
  return Object.hasOwn(READ_LABELS, toolName) ? READ_LABELS[toolName] : 'Reading workspace information';
}

module.exports = { READ_LABELS, STEP_KINDS, stepLabel };
