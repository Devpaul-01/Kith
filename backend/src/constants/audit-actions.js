// src/constants/audit-actions.js
//
// One frozen enum-like object is the single source of truth for audit
// action strings. Every `audit.log({ action: ... })` call site imports
// AUDIT_ACTIONS instead of typing the string, and the human-readable
// description map lives right next to it so the two can never drift out
// of sync.

const AUDIT_ACTIONS = Object.freeze({
  // Agent proposals and approval execution
  AGENT_ACTION_PROPOSED: 'agent.action_proposed',
  AGENT_ACTION_APPROVED: 'agent.action_approved',
  AGENT_ACTION_CONFIRMED: 'agent.action_confirmed',
  AGENT_ACTION_EXECUTED: 'agent.action_executed',
  AGENT_ACTION_REJECTED: 'agent.action_rejected',
  AGENT_ACTION_FAILED: 'agent.action_failed',
  // Containers
  CONTAINER_CREATED:                'container.created',
  CONTAINER_COMPLETED:              'container.completed',
  CONTAINER_ARCHIVED:               'container.archived',
  CONTAINER_DELETED:                'container.deleted',
  CONTAINER_RESTORED:               'container.restored',
  CONTAINER_SETTINGS_CHANGED:       'container.settings_changed',
  CONTAINER_PARTICIPANTS_ADDED:     'container.participants_added',
  CONTAINER_PARTICIPANT_UPDATED:    'container.participant_updated',
  CONTAINER_PARTICIPANT_REMOVED:    'container.participant_removed',
  CONTAINER_TARGET_SET:             'container.target_set',
  CONTAINER_CONVERTED_TO_RECURRING: 'container.converted_to_recurring',

  // Ledger
  LEDGER_CONFIRMED: 'ledger.confirmed',
  LEDGER_SUBMITTED: 'ledger.submitted',
  LEDGER_CORRECTED: 'ledger.corrected',
  LEDGER_DELETED:   'ledger.deleted',

  // Disputes
  DISPUTE_RAISED:   'dispute.raised',
  DISPUTE_RESOLVED: 'dispute.resolved',

  // Workspace
  WORKSPACE_SETTINGS_CHANGED:  'workspace.settings_changed',
  WORKSPACE_DELETED:           'workspace.deleted',
  WORKSPACE_ANNOUNCEMENT_SENT: 'workspace.announcement_sent',
  CONTRIBUTION_REMINDER_SENT: 'contribution.reminder_sent',

  // Members
  MEMBER_CREATED:  'member.created',
  MEMBER_UPDATED:  'member.updated',
  MEMBER_INVITED:  'member.invited',
  MEMBER_ACCEPTED: 'member.accepted',
  MEMBER_REMOVED:  'member.removed',

  // Groups
  GROUP_CREATED:        'group.created',
  GROUP_UPDATED:        'group.updated',
  GROUP_DELETED:        'group.deleted',
  GROUP_MEMBERS_ADDED:  'group.members_added',
  GROUP_MEMBER_REMOVED: 'group.member_removed',

  // Cycles
  CYCLE_OVERRIDE_APPLIED: 'cycle.override_applied',

  // Tasks
  TASK_CREATED:   'task.created',
  TASK_COMPLETED: 'task.completed',
  TASK_CONFIRMED: 'task.confirmed',
  TASK_REASSIGNED: 'task.reassigned',
  TASKS_BULK_CREATED: 'task.bulk_created',
  TASK_STATUS_OVERRIDDEN: 'task.status_overridden',
  TASK_DELETED: 'task.deleted',
  MILESTONE_DELETED: 'milestone.deleted',
});

// Human-readable description used by the workspace activity feed. Kept
// in the same file as the actions themselves so they cannot drift out of
// sync the way two separately-maintained lists could.
const AUDIT_ACTION_DESCRIPTIONS = Object.freeze({
  [AUDIT_ACTIONS.AGENT_ACTION_PROPOSED]: 'proposed an agent action',
  [AUDIT_ACTIONS.AGENT_ACTION_APPROVED]: 'approved an agent action',
  [AUDIT_ACTIONS.AGENT_ACTION_CONFIRMED]: 'explicitly confirmed a sensitive agent action',
  [AUDIT_ACTIONS.AGENT_ACTION_EXECUTED]: 'executed an agent action',
  [AUDIT_ACTIONS.AGENT_ACTION_REJECTED]: 'rejected an agent action',
  [AUDIT_ACTIONS.AGENT_ACTION_FAILED]: 'could not confirm an agent action',
  [AUDIT_ACTIONS.CONTAINER_CREATED]:                'created a container',
  [AUDIT_ACTIONS.CONTAINER_COMPLETED]:              'completed a container',
  [AUDIT_ACTIONS.CONTAINER_ARCHIVED]:               'archived a container',
  [AUDIT_ACTIONS.CONTAINER_DELETED]:                'deleted a container',
  [AUDIT_ACTIONS.CONTAINER_RESTORED]:               'restored a container',
  [AUDIT_ACTIONS.CONTAINER_SETTINGS_CHANGED]:       'updated container settings',
  [AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED]:     'added participants to a container',
  [AUDIT_ACTIONS.CONTAINER_PARTICIPANT_UPDATED]:    'updated a container participant',
  [AUDIT_ACTIONS.CONTAINER_PARTICIPANT_REMOVED]:    'removed a container participant',
  [AUDIT_ACTIONS.CONTAINER_TARGET_SET]:             'set a participant contribution target',
  [AUDIT_ACTIONS.CONTAINER_CONVERTED_TO_RECURRING]: 'converted event to recurring pool',
  [AUDIT_ACTIONS.LEDGER_CONFIRMED]:                 'confirmed a contribution',
  [AUDIT_ACTIONS.LEDGER_SUBMITTED]:                 'submitted a contribution',
  [AUDIT_ACTIONS.LEDGER_CORRECTED]:                 'added a correction',
  [AUDIT_ACTIONS.LEDGER_DELETED]:                   'deleted a ledger entry',
  [AUDIT_ACTIONS.DISPUTE_RAISED]:                   'raised a dispute',
  [AUDIT_ACTIONS.DISPUTE_RESOLVED]:                 'resolved a dispute',
  [AUDIT_ACTIONS.WORKSPACE_SETTINGS_CHANGED]:       'updated workspace settings',
  [AUDIT_ACTIONS.WORKSPACE_DELETED]:                'deleted workspace',
  [AUDIT_ACTIONS.WORKSPACE_ANNOUNCEMENT_SENT]:      'sent an announcement',
  [AUDIT_ACTIONS.CONTRIBUTION_REMINDER_SENT]:       'sent contribution reminders',
  [AUDIT_ACTIONS.MEMBER_CREATED]:                   'added a member',
  [AUDIT_ACTIONS.MEMBER_UPDATED]:                   'updated a member',
  [AUDIT_ACTIONS.MEMBER_INVITED]:                   'invited a new member',
  [AUDIT_ACTIONS.MEMBER_ACCEPTED]:                  'joined the workspace',
  [AUDIT_ACTIONS.MEMBER_REMOVED]:                   'removed a member',
  [AUDIT_ACTIONS.GROUP_CREATED]:                    'created a group',
  [AUDIT_ACTIONS.GROUP_UPDATED]:                    'updated a group',
  [AUDIT_ACTIONS.GROUP_DELETED]:                    'deleted a group',
  [AUDIT_ACTIONS.GROUP_MEMBERS_ADDED]:               'added members to a group',
  [AUDIT_ACTIONS.GROUP_MEMBER_REMOVED]:              'removed a member from a group',
  [AUDIT_ACTIONS.CYCLE_OVERRIDE_APPLIED]:           'applied cycle override',
  [AUDIT_ACTIONS.TASK_CREATED]:                     'created a task',
  [AUDIT_ACTIONS.TASK_COMPLETED]:                   'completed a task',
  [AUDIT_ACTIONS.TASK_CONFIRMED]:                   'confirmed a task',
  [AUDIT_ACTIONS.TASK_REASSIGNED]:                  'reassigned a task',
  [AUDIT_ACTIONS.TASKS_BULK_CREATED]:               'created tasks in bulk',
  [AUDIT_ACTIONS.TASK_STATUS_OVERRIDDEN]:           'overrode a task status',
  [AUDIT_ACTIONS.TASK_DELETED]:                     'deleted a task',
  [AUDIT_ACTIONS.MILESTONE_DELETED]:                'deleted a milestone',
});

/**
 * Human-readable description for an audit action, with metadata-aware
 * overrides for actions whose description depends on what changed.
 */
function describeAuditAction(action, metadata) {
  if (metadata?.fields?.length) return `changed ${metadata.fields.join(', ')}`;
  if (metadata?.keys?.length)   return `updated ${metadata.keys.join(', ')}`;
  if (metadata?.added_count !== undefined) {
    const s = metadata.added_count !== 1 ? 's' : '';
    return `added ${metadata.added_count} participant${s}`;
  }
  return AUDIT_ACTION_DESCRIPTIONS[action] || action.replace(/\./g, ' ');
}

module.exports = { AUDIT_ACTIONS, AUDIT_ACTION_DESCRIPTIONS, describeAuditAction };
