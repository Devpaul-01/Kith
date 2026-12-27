// src/constants/audit-actions.js
//
// One frozen enum-like object is the single source of truth for audit
// action strings. Every `audit.log({ action: ... })` call site imports
// AUDIT_ACTIONS instead of typing the string, and the human-readable
// description map lives right next to it so the two can never drift out
// of sync.

const AUDIT_ACTIONS = Object.freeze({
  // Containers
  CONTAINER_CREATED:                'container.created',
  CONTAINER_COMPLETED:              'container.completed',
  CONTAINER_ARCHIVED:               'container.archived',
  CONTAINER_DELETED:                'container.deleted',
  CONTAINER_RESTORED:               'container.restored',
  CONTAINER_SETTINGS_CHANGED:       'container.settings_changed',
  CONTAINER_PARTICIPANTS_ADDED:     'container.participants_added',
  CONTAINER_CONVERTED_TO_RECURRING: 'container.converted_to_recurring',
  CONTAINER_PUBLIC_LINK_REVOKED:    'container.public_link_revoked',

  // Milestones
  MILESTONE_CREATED:     'milestone.created',
  MILESTONE_UPDATED:     'milestone.updated',
  MILESTONE_DELETED:     'milestone.deleted',
  MILESTONE_PHOTO_ADDED: 'milestone.photo_added',

  // Ledger
  LEDGER_CONFIRMED: 'ledger.confirmed',
  LEDGER_SUBMITTED: 'ledger.submitted',
  LEDGER_CORRECTED: 'ledger.corrected',
  LEDGER_DELETED:   'ledger.deleted',
  LEDGER_REJECTED:  'ledger.rejected',

  // Disputes
  DISPUTE_RAISED:   'dispute.raised',
  DISPUTE_RESOLVED: 'dispute.resolved',

  // Workspace
  WORKSPACE_SETTINGS_CHANGED:  'workspace.settings_changed',
  WORKSPACE_DELETED:           'workspace.deleted',
  WORKSPACE_ANNOUNCEMENT_SENT: 'workspace.announcement_sent',

  // Members
  MEMBER_CREATED:  'member.created',
  MEMBER_INVITED:  'member.invited',
  MEMBER_ACCEPTED: 'member.accepted',
  MEMBER_REMOVED:  'member.removed',
  // Privilege / access changes (ACT-05). Written by member.service#updateMember.
  MEMBER_ROLE_CHANGED: 'member.role_changed',
  MEMBER_DEACTIVATED:  'member.deactivated',
  MEMBER_REACTIVATED:  'member.reactivated',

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
});

// Human-readable description used by the workspace activity feed. Kept
// in the same file as the actions themselves so they cannot drift out of
// sync the way two separately-maintained lists could.
const AUDIT_ACTION_DESCRIPTIONS = Object.freeze({
  [AUDIT_ACTIONS.CONTAINER_CREATED]:                'created a container',
  [AUDIT_ACTIONS.CONTAINER_COMPLETED]:              'completed a container',
  [AUDIT_ACTIONS.CONTAINER_ARCHIVED]:               'archived a container',
  [AUDIT_ACTIONS.CONTAINER_DELETED]:                'deleted a container',
  [AUDIT_ACTIONS.CONTAINER_RESTORED]:               'restored a container',
  [AUDIT_ACTIONS.CONTAINER_SETTINGS_CHANGED]:       'updated container settings',
  [AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED]:     'added participants to a container',
  [AUDIT_ACTIONS.CONTAINER_CONVERTED_TO_RECURRING]: 'converted event to recurring pool',
  [AUDIT_ACTIONS.CONTAINER_PUBLIC_LINK_REVOKED]:    'turned off a container public page',
  [AUDIT_ACTIONS.MILESTONE_CREATED]:                'added a milestone',
  [AUDIT_ACTIONS.MILESTONE_UPDATED]:                'updated a milestone',
  [AUDIT_ACTIONS.MILESTONE_DELETED]:                'deleted a milestone',
  [AUDIT_ACTIONS.MILESTONE_PHOTO_ADDED]:            'added a milestone photo',
  [AUDIT_ACTIONS.LEDGER_CONFIRMED]:                 'confirmed a contribution',
  [AUDIT_ACTIONS.LEDGER_SUBMITTED]:                 'submitted a contribution',
  [AUDIT_ACTIONS.LEDGER_CORRECTED]:                 'added a correction',
  [AUDIT_ACTIONS.LEDGER_DELETED]:                   'deleted a ledger entry',
  [AUDIT_ACTIONS.LEDGER_REJECTED]:                  'rejected a contribution',
  [AUDIT_ACTIONS.DISPUTE_RAISED]:                   'raised a dispute',
  [AUDIT_ACTIONS.DISPUTE_RESOLVED]:                 'resolved a dispute',
  [AUDIT_ACTIONS.WORKSPACE_SETTINGS_CHANGED]:       'updated workspace settings',
  [AUDIT_ACTIONS.WORKSPACE_DELETED]:                'deleted workspace',
  [AUDIT_ACTIONS.WORKSPACE_ANNOUNCEMENT_SENT]:      'sent an announcement',
  [AUDIT_ACTIONS.MEMBER_CREATED]:                   'added a member',
  [AUDIT_ACTIONS.MEMBER_INVITED]:                   'invited a new member',
  [AUDIT_ACTIONS.MEMBER_ACCEPTED]:                  'joined the workspace',
  [AUDIT_ACTIONS.MEMBER_REMOVED]:                   'removed a member',
  [AUDIT_ACTIONS.MEMBER_ROLE_CHANGED]:              "changed a member's role",
  [AUDIT_ACTIONS.MEMBER_DEACTIVATED]:               'deactivated a member',
  [AUDIT_ACTIONS.MEMBER_REACTIVATED]:               'reactivated a member',
  [AUDIT_ACTIONS.GROUP_CREATED]:                    'created a group',
  [AUDIT_ACTIONS.GROUP_UPDATED]:                    'updated a group',
  [AUDIT_ACTIONS.GROUP_DELETED]:                    'deleted a group',
  [AUDIT_ACTIONS.GROUP_MEMBERS_ADDED]:               'added members to a group',
  [AUDIT_ACTIONS.GROUP_MEMBER_REMOVED]:              'removed a member from a group',
  [AUDIT_ACTIONS.CYCLE_OVERRIDE_APPLIED]:           'applied cycle override',
  [AUDIT_ACTIONS.TASK_CREATED]:                     'created a task',
  [AUDIT_ACTIONS.TASK_COMPLETED]:                   'completed a task',
  [AUDIT_ACTIONS.TASK_CONFIRMED]:                   'confirmed a task',
});

// Short labels for the Activities page (Action filter and entry titles). Served
// to the UI by GET /audit-log/actions so the filter can never drift from the
// actions the backend can write (ACT-09). A unit test asserts every action in
// AUDIT_ACTIONS has both a label and a description.
const AUDIT_ACTION_LABELS = Object.freeze({
  [AUDIT_ACTIONS.CONTAINER_CREATED]:                'Container Created',
  [AUDIT_ACTIONS.CONTAINER_COMPLETED]:              'Container Completed',
  [AUDIT_ACTIONS.CONTAINER_ARCHIVED]:               'Container Archived',
  [AUDIT_ACTIONS.CONTAINER_DELETED]:                'Container Deleted',
  [AUDIT_ACTIONS.CONTAINER_RESTORED]:               'Container Restored',
  [AUDIT_ACTIONS.CONTAINER_SETTINGS_CHANGED]:       'Container Settings Changed',
  [AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED]:     'Participants Added',
  [AUDIT_ACTIONS.CONTAINER_CONVERTED_TO_RECURRING]: 'Converted to Recurring',
  [AUDIT_ACTIONS.CONTAINER_PUBLIC_LINK_REVOKED]:    'Public Page Turned Off',
  [AUDIT_ACTIONS.MILESTONE_CREATED]:                'Milestone Added',
  [AUDIT_ACTIONS.MILESTONE_UPDATED]:                'Milestone Updated',
  [AUDIT_ACTIONS.MILESTONE_DELETED]:                'Milestone Deleted',
  [AUDIT_ACTIONS.MILESTONE_PHOTO_ADDED]:            'Milestone Photo Added',
  [AUDIT_ACTIONS.LEDGER_CONFIRMED]:                 'Contribution Confirmed',
  [AUDIT_ACTIONS.LEDGER_SUBMITTED]:                 'Contribution Submitted',
  [AUDIT_ACTIONS.LEDGER_CORRECTED]:                 'Correction Added',
  [AUDIT_ACTIONS.LEDGER_DELETED]:                   'Ledger Entry Deleted',
  [AUDIT_ACTIONS.LEDGER_REJECTED]:                  'Contribution Rejected',
  [AUDIT_ACTIONS.DISPUTE_RAISED]:                   'Dispute Raised',
  [AUDIT_ACTIONS.DISPUTE_RESOLVED]:                 'Dispute Resolved',
  [AUDIT_ACTIONS.WORKSPACE_SETTINGS_CHANGED]:       'Workspace Settings Changed',
  [AUDIT_ACTIONS.WORKSPACE_DELETED]:                'Workspace Deleted',
  [AUDIT_ACTIONS.WORKSPACE_ANNOUNCEMENT_SENT]:      'Announcement Sent',
  [AUDIT_ACTIONS.MEMBER_CREATED]:                   'Member Added',
  [AUDIT_ACTIONS.MEMBER_INVITED]:                   'Member Invited',
  [AUDIT_ACTIONS.MEMBER_ACCEPTED]:                  'Member Joined',
  [AUDIT_ACTIONS.MEMBER_REMOVED]:                   'Member Removed',
  [AUDIT_ACTIONS.MEMBER_ROLE_CHANGED]:              'Member Role Changed',
  [AUDIT_ACTIONS.MEMBER_DEACTIVATED]:               'Member Deactivated',
  [AUDIT_ACTIONS.MEMBER_REACTIVATED]:               'Member Reactivated',
  [AUDIT_ACTIONS.GROUP_CREATED]:                    'Group Created',
  [AUDIT_ACTIONS.GROUP_UPDATED]:                    'Group Updated',
  [AUDIT_ACTIONS.GROUP_DELETED]:                    'Group Deleted',
  [AUDIT_ACTIONS.GROUP_MEMBERS_ADDED]:              'Members Added to Group',
  [AUDIT_ACTIONS.GROUP_MEMBER_REMOVED]:             'Member Removed from Group',
  [AUDIT_ACTIONS.CYCLE_OVERRIDE_APPLIED]:           'Cycle Override Applied',
  [AUDIT_ACTIONS.TASK_CREATED]:                     'Task Created',
  [AUDIT_ACTIONS.TASK_COMPLETED]:                   'Task Completed',
  [AUDIT_ACTIONS.TASK_CONFIRMED]:                   'Task Confirmed',
});

/** Every action the backend can write, as { value, label }, for the Action filter. */
function listAuditActions() {
  return Object.values(AUDIT_ACTIONS).map((value) => ({
    value,
    label: AUDIT_ACTION_LABELS[value] || value.replace(/[._]/g, ' '),
  }));
}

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

// Actions that ordinary (non-admin) members may see in the dashboard's
// Recent Activity feed. Deliberately a short allowlist rather than "everything
// except X", so any action added to AUDIT_ACTIONS later stays admin-only until
// someone decides it is safe to show. Left out on purpose: who submitted or
// corrected a payment, rejections and deletions, disputes, settings changes,
// and member invites/removals. Admins still see everything on the Activities
// page.
const MEMBER_VISIBLE_ACTIONS = Object.freeze([
  AUDIT_ACTIONS.CONTAINER_CREATED,
  AUDIT_ACTIONS.CONTAINER_COMPLETED,
  AUDIT_ACTIONS.LEDGER_CONFIRMED,
  AUDIT_ACTIONS.WORKSPACE_ANNOUNCEMENT_SENT,
  AUDIT_ACTIONS.MEMBER_ACCEPTED,
  AUDIT_ACTIONS.TASK_COMPLETED,
]);

// Labels for metadata keys we know about. Anything else is humanised from the
// key name. Keys that look like identifiers are never shown (see below).
const DETAIL_LABELS = Object.freeze({
  name:                 'Name',
  title:                'Title',
  display_name:         'Member',
  container_type:       'Type',
  is_proxy:             'Proxy member',
  previous_role:        'Previous role',
  new_role:             'New role',
  reason:               'Reason',
  previous_amount:      'Previous amount',
  corrected_amount:     'Corrected amount',
  fields:               'Changed',
  keys:                 'Updated',
  added_count:          'Added',
  initial_member_count: 'Members',
  recipient_count:      'Recipients',
  target_role:          'Sent to',
  override_type:        'Override',
  // Snapshots of what an entry acted on, written at the time of the action so
  // they survive a later rename or delete (ACT-06).
  container_name:        'Container',
  source_container_name: 'Converted from',
  member_name:           'Member',
  group_name:            'Group',
  contributor_name:      'Contributor',
  amount:                'Amount',
  outcome:               'Outcome',
  permanent:             'Permanently deleted',
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_KEY_RE = /(^id$|_ids?$)/i;

// Machine codes written by one-off cleanup migrations (004), spelled out for readers.
const REASON_CODES = Object.freeze({
  legacy_completion_duplicate: 'Automatic cleanup of a duplicate completion milestone',
});

function humanizeKey(key) {
  const spaced = key.replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatDetailValue(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number')  return String(value);
  if (typeof value === 'string')  return UUID_RE.test(value) ? null : value;
  if (Array.isArray(value)) {
    const parts = value.map(formatDetailValue).filter((v) => v !== null);
    return parts.length ? parts.join(', ') : null;
  }
  return null; // nested objects are not shown
}

// Reading order for the details of one entry: what it was about, then before -> after.
const DETAIL_ORDER = [
  'source_container_name', 'container_name', 'group_name', 'member_name', 'display_name', 'contributor_name',
  'amount', 'previous_amount', 'corrected_amount', 'previous_role', 'new_role',
];

/**
 * Readable label/value pairs for an audit entry's metadata, for the admin
 * Activities page. Never returns raw ids: identifier-shaped keys
 * (`id`, `*_id`, `*_ids`) and UUID-shaped values are dropped, so the page
 * never has to render a JSON blob of database ids.
 * @returns {{label: string, value: string}[]}
 */
function describeAuditDetails(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return [];

  // Postgres jsonb does not keep the order keys were written in (it would show "New role"
  // above "Previous role"), so put them in reading order here. Keys not listed follow,
  // in the order the database returned them.
  const rank = (key) => {
    const i = DETAIL_ORDER.indexOf(key);
    return i === -1 ? DETAIL_ORDER.length : i;
  };

  const details = [];
  for (const [key, raw] of Object.entries(metadata).sort(([a], [b]) => rank(a) - rank(b))) {
    if (ID_KEY_RE.test(key)) continue;
    const value = formatDetailValue(key === 'reason' ? (REASON_CODES[raw] ?? raw) : raw);
    if (value === null) continue;
    details.push({ label: DETAIL_LABELS[key] || humanizeKey(key), value });
  }
  return details;
}

module.exports = {
  AUDIT_ACTIONS,
  AUDIT_ACTION_DESCRIPTIONS,
  AUDIT_ACTION_LABELS,
  MEMBER_VISIBLE_ACTIONS,
  listAuditActions,
  describeAuditAction,
  describeAuditDetails,
};
