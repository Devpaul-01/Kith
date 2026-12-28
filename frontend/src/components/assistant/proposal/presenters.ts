// Turns the server's approval cards into labelled rows. Card `parameters` and
// record ids are never shown.
import { format, isValid, parseISO } from 'date-fns';
import { KEYS } from '@/constants/queryKeys';
import type { Proposal } from '@/types/agent';

export type CardValue =
  | { kind: 'text'; text: string }
  | { kind: 'money'; amount: number; currency: string };

export interface CardRow {
  label: string;
  /** Present for a change to an existing record; absent for new information. */
  before?: CardValue;
  after: CardValue;
}

export interface CardView {
  caption?: string;
  rows: CardRow[];
}

interface ToolText { title: string; outcome: string; confirmVerb?: string }

export const PROPOSAL_TOOLS: Record<string, ToolText> = {
  mark_notification_read: { title: 'Mark notification as read', outcome: 'Notification marked as read' },
  mark_all_notifications_read: { title: 'Mark all notifications as read', outcome: 'Notifications marked as read' },
  update_my_profile: { title: 'Update your profile', outcome: 'Profile updated' },
  delete_contact: { title: 'Delete contact', outcome: 'Contact deleted' },
  update_task: { title: 'Update task', outcome: 'Task updated' },
  admin_confirm_task: { title: 'Confirm task completion', outcome: 'Task completion confirmed' },
  create_task: { title: 'Create task', outcome: 'Task created' },
  raise_dispute: { title: 'Raise dispute', outcome: 'Dispute opened', confirmVerb: 'raise this dispute' },
  resolve_dispute: { title: 'Resolve dispute', outcome: 'Dispute resolved', confirmVerb: 'resolve this dispute' },
  add_dispute_note: { title: 'Add dispute note', outcome: 'Note added to the dispute' },
  archive_container: { title: 'Archive container', outcome: 'Container archived' },
  reassign_task: { title: 'Reassign task', outcome: 'Task reassigned' },
  add_participants: { title: 'Add participant', outcome: 'Participant added' },
  create_ledger_entry: { title: 'Submit contribution', outcome: 'Contribution submitted for admin review' },
  confirm_ledger_entry: { title: 'Confirm contribution', outcome: 'Contribution confirmed' },
  create_container: { title: 'Create container', outcome: 'Container created' },
  create_member: { title: 'Create member', outcome: 'Member created' },
  add_correction: { title: 'Add correction', outcome: 'Correction recorded', confirmVerb: 'add this correction' },
  delete_ledger_entry: { title: 'Delete contribution', outcome: 'Contribution deleted', confirmVerb: 'delete this contribution' },
  delete_proof: { title: 'Remove proof', outcome: 'Proof removed', confirmVerb: 'remove this proof' },
  record_contribution_for_member: { title: 'Record contribution for a member', outcome: 'Contribution recorded and confirmed', confirmVerb: 'record this contribution' },
  create_group: { title: 'Create group', outcome: 'Group created' },
  update_group: { title: 'Update group', outcome: 'Group updated' },
  add_group_members: { title: 'Add group members', outcome: 'Members added to the group' },
  delete_group: { title: 'Delete group', outcome: 'Group deleted', confirmVerb: 'delete this group' },
  create_invite: { title: 'Create invite link', outcome: 'Invite link created' },
  revoke_invite: { title: 'Revoke invite', outcome: 'Invite revoked', confirmVerb: 'revoke this invite' },
  update_container: { title: 'Update container', outcome: 'Container updated' },
  update_member: { title: 'Update member', outcome: 'Member updated' },
  add_participants_batch: { title: 'Add participants', outcome: 'Participants added' },
  update_participant: { title: 'Update participant', outcome: 'Participant updated' },
  bulk_create_tasks: { title: 'Create tasks', outcome: 'Tasks created' },
  set_target: { title: 'Set contribution target', outcome: 'Target set', confirmVerb: 'set this target' },
  override_cycle: { title: 'Override cycle', outcome: 'Cycle override applied', confirmVerb: 'apply this override' },
  override_task_status: { title: 'Override task status', outcome: 'Task status overridden', confirmVerb: 'override this task status' },
  complete_container: { title: 'Complete container', outcome: 'Container completed', confirmVerb: 'complete this container' },
  delete_container: { title: 'Delete container', outcome: 'Container deleted', confirmVerb: 'delete this container' },
  remove_participant: { title: 'Remove participant', outcome: 'Participant removed', confirmVerb: 'remove this participant' },
  delete_member: { title: 'Remove member', outcome: 'Member removed', confirmVerb: 'remove this member' },
  delete_task: { title: 'Delete task', outcome: 'Task deleted', confirmVerb: 'delete this task' },
  delete_milestone: { title: 'Delete milestone', outcome: 'Milestone deleted', confirmVerb: 'delete this milestone' },
  update_task_details: { title: 'Edit task', outcome: 'Task updated' },
  create_milestone: { title: 'Add milestone', outcome: 'Milestone added' },
  update_milestone: { title: 'Edit milestone', outcome: 'Milestone updated' },
  restore_container: { title: 'Restore container', outcome: 'Container restored' },
  create_public_link: { title: 'Public link', outcome: 'Public link created' },
  add_participants_from_group: { title: 'Add a group', outcome: 'Group added' },
  announce_to_workspace: { title: 'Send announcement', outcome: 'Announcement sent' },
  remind_members: { title: 'Send payment reminders', outcome: 'Reminders sent' },
  remove_group_member: { title: 'Remove from group', outcome: 'Removed from the group' },
  convert_to_recurring: { title: 'Make recurring', outcome: 'Recurring pool created' },
  confirm_pending_payments: { title: 'Confirm payments', outcome: 'Payments confirmed', confirmVerb: 'confirm these payments' },
};

export function outcomeLine(proposal: Proposal): string {
  if (proposal.tool === 'update_task') {
    return proposal.after.status === 'completed' ? 'Task marked completed' : 'Task set to in progress';
  }
  if (proposal.tool === 'override_cycle') {
    return OVERRIDE_OUTCOMES[String(proposal.after.override_type)] ?? PROPOSAL_TOOLS.override_cycle.outcome;
  }
  return PROPOSAL_TOOLS[proposal.tool]?.outcome ?? 'The change was made';
}

const OVERRIDE_OUTCOMES: Record<string, string> = {
  pause_pool: 'Cycle paused',
  skip_member: "Member's target removed from the cycle",
  adjust_target: 'Cycle target adjusted',
};

export function confirmVerb(tool: string): string {
  return PROPOSAL_TOOLS[tool]?.confirmVerb ?? 'carry out this action';
}

type Data = Record<string, unknown>;
const object = (value: unknown): Data =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {};

export function humanise(key: string): string {
  const words = key.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const CODE_KEYS = new Set([
  'status', 'payment_method', 'relationship_category', 'event_type_category', 'container_type', 'role',
]);
const DATE_KEYS = /(_date|_at|_start|_end|date_of_birth)$/;
const hiddenKey = (key: string) => key === 'id' || /_id$/.test(key) || /_(by|ids)$/.test(key);

const text = (value: string): CardValue => ({ kind: 'text', text: value });

export function formatValue(key: string, value: unknown): CardValue {
  if (value === null || value === undefined || value === '') return text('—');
  if (typeof value === 'boolean') return text(value ? 'Yes' : 'No');
  if (Array.isArray(value)) {
    if (value.length === 0) return text('—');
    const shown = value.slice(0, 10).map((item) => (typeof item === 'object' ? 'item' : String(item))).join(', ');
    return text(value.length > 10 ? `${shown} +${value.length - 10} more` : shown);
  }
  if (typeof value === 'string') {
    if (value === 'on_approval' || value === 'on_confirmation' || value === 'on_execution') return text('When approved');
    if (DATE_KEYS.test(key)) {
      const date = parseISO(value);
      if (isValid(date)) return text(format(date, 'd MMM yyyy'));
    }
    if (CODE_KEYS.has(key)) return text(humanise(value));
    return text(value);
  }
  if (typeof value === 'object') return text('—');
  return text(String(value));
}

const money = (amount: unknown, currency: unknown): CardValue =>
  Number.isFinite(Number(amount)) && typeof currency === 'string'
    ? { kind: 'money', amount: Number(amount), currency }
    : text(String(amount ?? '—'));

const fresh = (label: string, key: string, value: unknown): CardRow => ({ label, after: formatValue(key, value) });
const change = (label: string, key: string, before: unknown, after: unknown): CardRow =>
  ({ label, before: formatValue(key, before), after: formatValue(key, after) });

const caption = (...parts: unknown[]) => parts.filter((p) => typeof p === 'string' && p).join(' · ') || undefined;

/** Rows for the fields that actually change, in the given order. */
function editedRows(labels: Record<string, string>, view: Data, after: Data): CardRow[] {
  return Object.entries(labels).filter(([key]) => view[key] !== after[key])
    .map(([key, label]) => change(label, key, view[key], after[key]));
}

function genericRows(proposal: Proposal): CardRow[] {
  return Object.entries(proposal.after)
    .filter(([key, value]) => !hiddenKey(key) && (value === null || typeof value !== 'object' || Array.isArray(value)))
    .map(([key, value]) => {
      const had = Object.prototype.hasOwnProperty.call(proposal.before, key);
      return had ? change(humanise(key), key, proposal.before[key], value) : fresh(humanise(key), key, value);
    });
}

const plainText = (value: CardValue): string => (value.kind === 'text' ? value.text : `${value.amount} ${value.currency}`);
const shown = (key: string, value: unknown): string => plainText(formatValue(key, value));
const num = (value: unknown): number => (Number.isFinite(Number(value)) ? Number(value) : 0);
const plural = (n: unknown, noun: string): string => `${num(n)} ${noun}${num(n) === 1 ? '' : 's'}`;
const sentence = (parts: string[]): string => parts.join(', ');
const objects = (value: unknown): Data[] => (Array.isArray(value) ? value.map(object) : []);
const present = (value: unknown): boolean => value !== null && value !== undefined && value !== '';
const joinNames = (names: unknown[]): string => {
  const list = names.filter((name): name is string => typeof name === 'string' && name !== '');
  if (list.length === 0) return '—';
  return list.length > 6 ? `${list.slice(0, 6).join(', ')} +${list.length - 6} more` : list.join(', ');
};

/** Rows share a React key (their label), so repeated labels get a suffix. */
function uniqueLabels(rows: CardRow[]): CardRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const n = (seen.get(row.label) ?? 0) + 1;
    seen.set(row.label, n);
    return n === 1 ? row : { ...row, label: `${row.label} (${n})` };
  });
}

const MAX_LIST_ROWS = 20;

/** One row per field that changed, comparing the reviewed record with the proposed changes. */
function changeRows(labels: Record<string, string>, current: Data, changes: Data, currency?: unknown): CardRow[] {
  return Object.keys(labels)
    .filter((key) => Object.prototype.hasOwnProperty.call(changes, key))
    .map((key) => {
      if (key === 'budget_target') {
        return {
          label: labels[key],
          ...(present(current[key]) ? { before: money(current[key], currency) } : {}),
          after: present(changes[key]) ? money(changes[key], currency) : text('—'),
        };
      }
      return change(labels[key], key, current[key], changes[key]);
    });
}

const CONTAINER_LABELS: Record<string, string> = {
  name: 'Name', subtitle: 'Subtitle', description: 'Description', container_type: 'Type',
  event_date: 'Event date', event_type: 'Event type', event_type_category: 'Event category',
  recurrence_start: 'Recurrence starts', recurrence_end: 'Recurrence ends',
  carry_forward_unpaid: 'Carry forward unpaid amounts', budget_target: 'Budget target',
  public_show_names: 'Show names on the public page', enable_money: 'Money tracking', enable_tasks: 'Tasks',
};
const MEMBER_LABELS: Record<string, string> = {
  display_name: 'Name', relationship_to_head: 'Relationship', relationship_category: 'Category',
  date_of_birth: 'Date of birth', admin_notes: 'Admin notes', role: 'Role', is_proxy: 'Managed by an admin (proxy)',
};
const PARTICIPANT_LABELS: Record<string, string> = {
  money_enabled: 'Takes part in money', tasks_enabled: 'Takes part in tasks', role: 'Role',
  notes: 'Notes', exclude_from_public: 'Hidden from the public page',
};
const OVERRIDE_TEXT: Record<string, string> = {
  pause_pool: 'Pause this cycle for everyone',
  skip_member: "Remove this member's target for the cycle",
  adjust_target: "Replace this member's target for the cycle",
};
const OVERRIDE_EFFECT_TEXT: Record<string, string> = {
  cycle_skipped_member_targets_kept: 'The cycle is skipped. Member targets and contributions are kept.',
  member_target_removed: 'The target is removed and not replaced.',
  member_target_replaced: 'The target is replaced.',
};

const targetValue = (target: Data): CardValue | undefined =>
  present(target.target_amount) ? money(target.target_amount, target.target_currency) : undefined;

const withBefore = (row: CardRow, before: CardValue | undefined): CardRow => (before ? { ...row, before } : row);

const kept = (counts: [unknown, string][]): string =>
  sentence(counts.filter(([n]) => num(n) > 0).map(([n, noun]) => plural(n, noun))) || 'Nothing else is affected';

const BUILDERS: Record<string, (before: Data, after: Data) => CardView> = {
  // Reviewed actions keep the stored record in `before.view`; `after` is what approving produces.
  create_milestone: (_before, after) => ({ caption: caption(after.title), rows: [
    fresh('Title', 'title', after.title), fresh('Date', 'milestone_date', after.milestone_date),
    fresh('Type', 'status', after.milestone_type), fresh('Description', 'description', after.description),
  ] }),
  update_milestone: (before, after) => {
    const view = object(before.view);
    return { caption: caption(view.title), rows: editedRows(
      { title: 'Title', milestone_date: 'Date', milestone_type: 'Type', description: 'Description' }, view, after) };
  },
  restore_container: (before) => {
    const view = object(before.view);
    return { caption: caption(view.name), rows: [
      change('State', 'summary', 'Deleted', 'Restored'), fresh('Deleted on', 'created_at', view.deleted_at),
    ] };
  },
  create_public_link: (before) => {
    const view = object(before.view);
    const rows = [
      fresh('Who can see it', 'summary', 'Anyone with the link, without signing in'),
      fresh('Member names', 'summary', view.show_names ? 'Shown' : 'Hidden'),
    ];
    if (view.has_link) rows.push(fresh('Old link', 'summary', 'Stops working'));
    rows.push(fresh('Link', 'summary', 'Shown once, after you approve'));
    return { caption: caption(view.name), rows };
  },
  add_participants_from_group: (before, after) => {
    const view = object(before.view);
    return { caption: caption(view.group_name, view.container_name), rows: [
      fresh('Adding', 'count', after.adding),
      fresh('Names', 'summary', joinNames(objects(view.to_add).map((member) => member.name))),
      fresh('Already participants', 'count', view.already_in),
      fresh('Inactive, skipped', 'count', view.inactive),
    ] };
  },
  announce_to_workspace: (_before, after) => ({ rows: [
    fresh('Recipients', 'count', after.recipient_count), fresh('Title', 'title', after.title),
    fresh('Message', 'description', after.body),
    fresh('Sent to', 'summary', after.audience === 'all' ? 'Everyone' : after.audience === 'admin' ? 'Admins' : 'Members'),
  ] }),
  remind_members: (before) => {
    const view = object(before.view);
    const recipients = objects(view.recipients);
    const rows: CardRow[] = [
      fresh('Reminding', 'count', recipients.length),
      fresh('Who', 'summary', joinNames(recipients.map((r) => `${String(r.name)} (${String(r.amount)} ${String(r.currency)})`))),
    ];
    if (num(view.recently_reminded) > 0) rows.push(fresh('Reminded in the last day, skipped', 'count', view.recently_reminded));
    if (num(view.not_reachable) > 0) rows.push(fresh('Cannot receive notifications', 'count', view.not_reachable));
    return { caption: caption(view.container_name), rows };
  },
  confirm_pending_payments: (before, after) => {
    const view = object(before.view);
    const rows: CardRow[] = [
      fresh('Confirming', 'count', after.confirming),
      { label: 'Total', after: money(after.total, after.currency) },
      ...objects(view.entries).map((entry, index) => fresh(`${index + 1}. ${String(entry.name)}`, 'summary',
        `${String(entry.amount)} ${String(view.currency)} · ${entry.has_proof ? 'proof attached' : 'no proof'}`)),
    ];
    if (num(view.in_dispute) > 0) rows.push(fresh('In dispute, left out', 'count', view.in_dispute));
    if (num(view.not_eligible) > 0) rows.push(fresh('Cannot be confirmed here, left out', 'count', view.not_eligible));
    if (num(view.not_included) > 0) rows.push(fresh('Still pending after this', 'count', view.not_included));
    return { caption: caption(view.container_name), rows };
  },
  remove_group_member: (before, after) => {
    const view = object(before.view);
    return { caption: caption(view.member_name, view.group_name), rows: [
      change('Members in group', 'count', view.member_count, after.member_count),
      fresh('Workspace membership', 'summary', 'Not changed'),
    ] };
  },
  convert_to_recurring: (before, after) => {
    const view = object(before.view);
    const rows: CardRow[] = [
      fresh('New pool', 'title', after.name), fresh('Repeats', 'status', after.recurrence_cadence),
      fresh('Starts', 'due_date', after.recurrence_start),
    ];
    if (present(after.recurrence_end)) rows.push(fresh('Ends', 'due_date', after.recurrence_end));
    if (present(after.recurrence_days)) rows.push(fresh('Every (days)', 'count', after.recurrence_days));
    rows.push(fresh('Unpaid carried forward', 'summary', after.carry_forward_unpaid ? 'Yes' : 'No'));
    rows.push(fresh('Original event', 'summary', 'Kept as it is'));
    return { caption: caption(view.name), rows };
  },
  update_task_details: (before, after) => {
    const view = object(before.view);
    return { caption: caption(view.title, view.container_name), rows: editedRows(
      { title: 'Title', due_date: 'Due date', description: 'Description' }, view, after) };
  },
  mark_notification_read: (before) => ({
    caption: caption(before.title),
    rows: [change('Read', 'is_read', false, true)],
  }),
  mark_all_notifications_read: (before, after) => ({
    rows: [change('Unread notifications', 'unread_count', before.unread_count, after.unread_count)],
  }),
  delete_contact: (before) => ({
    caption: 'This contact will be removed from your account.',
    rows: [
      fresh('Type', 'status', typeof before.type === 'string' ? humanise(before.type) : before.type),
      fresh('Contact', 'value', before.value),
      ...(before.label ? [fresh('Label', 'label', before.label)] : []),
    ],
  }),
  update_task: (before, after) => ({
    caption: caption(before.title),
    rows: [
      change('Status', 'status', before.status, after.status),
      change('Completion note', 'completion_note', before.completion_note, after.completion_note),
    ],
  }),
  admin_confirm_task: (before) => ({
    caption: caption(before.title, before.container_name),
    rows: [
      fresh('Completed', 'completed_at', before.completed_at),
      fresh('Completion note', 'completion_note', before.completion_note),
      fresh('Proof files', 'count', Array.isArray(before.proofs) ? before.proofs.length : 0),
      change('Admin confirmation', 'confirmation', 'Not confirmed', 'Confirmed'),
    ],
  }),
  create_task: (before, after) => ({
    caption: caption(before.container_name),
    rows: [
      fresh('Title', 'title', after.title),
      fresh('Description', 'description', after.description),
      fresh('Assigned to', 'assignee', object(before.assignee).display_name ?? 'Unassigned'),
      fresh('Due', 'due_date', after.due_date),
    ],
  }),
  archive_container: (before, after) => {
    const container = object(before.container);
    return { caption: caption(container.name), rows: [change('Status', 'status', container.status, after.status)] };
  },
  reassign_task: (before) => {
    const task = object(before.task);
    return {
      caption: caption(task.title, object(before.container).name),
      rows: [change('Assigned to', 'assignee', task.assigned_to ? 'Current assignee' : 'Unassigned',
        object(before.assignee).display_name)],
    };
  },
  add_participants: (before, after) => ({
    caption: caption(before.container_name),
    rows: [
      fresh('Member', 'member', before.display_name),
      fresh('Takes part in money', 'money_enabled', after.money_enabled),
      fresh('Takes part in tasks', 'tasks_enabled', after.tasks_enabled),
    ],
  }),
  create_ledger_entry: (before, after) => ({
    caption: caption(before.container_name),
    rows: [
      { label: 'Amount', after: money(after.original_amount, after.original_currency) },
      fresh('Payment method', 'payment_method', after.payment_method),
      fresh('Note', 'note', after.note),
      fresh('Status', 'status', after.status),
    ],
  }),
  confirm_ledger_entry: (before, after) => ({
    caption: caption(before.contributor_display_name, before.container_name),
    rows: [
      { label: 'Amount', after: money(before.original_amount, before.original_currency) },
      fresh('Payment method', 'payment_method', before.payment_method),
      fresh('Note', 'note', before.note),
      change('Status', 'status', before.status, after.status),
    ],
  }),
  raise_dispute: (before, after) => {
    const entry = object(before.entry);
    return {
      caption: caption(before.container_name),
      rows: [
        { label: 'Contribution', after: money(entry.original_amount, entry.original_currency) },
        change('Contribution status', 'status', entry.status, object(after.entry).status),
        fresh('Reason', 'reason', object(after.dispute).reason),
      ],
    };
  },
  resolve_dispute: (before, after) => {
    const entry = object(before.entry);
    const dispute = object(before.dispute);
    return {
      caption: caption(before.contributor_display_name, before.container_name),
      rows: [
        { label: 'Contribution', after: money(entry.original_amount, entry.original_currency) },
        fresh('Reason raised', 'reason', dispute.reason),
        fresh('Resolution', 'resolution_note', object(after.dispute).resolution_note),
        change('Dispute status', 'status', dispute.status, object(after.dispute).status),
        change('Contribution status', 'status', entry.status, object(after.entry).status),
      ],
    };
  },
  add_dispute_note: (before, after) => ({
    caption: caption(object(before.dispute).reason),
    rows: [fresh('Note', 'note', object(after.note).note)],
  }),
  create_container: (_before, after) => ({
    rows: [
      fresh('Name', 'name', after.name),
      fresh('Subtitle', 'subtitle', after.subtitle),
      fresh('Description', 'description', after.description),
      fresh('Event date', 'event_date', after.event_date),
      fresh('Money tracking', 'enable_money', after.enable_money),
      fresh('Tasks', 'enable_tasks', after.enable_tasks),
    ],
  }),
  create_member: (_before, after) => ({
    rows: [
      fresh('Name', 'display_name', after.display_name),
      fresh('Relationship', 'relationship_to_head', after.relationship_to_head),
      fresh('Category', 'relationship_category', after.relationship_category),
      fresh('Date of birth', 'date_of_birth', after.date_of_birth),
      fresh('Managed by an admin (proxy)', 'is_proxy', after.is_proxy),
      fresh('Admin notes', 'admin_notes', after.admin_notes),
    ],
  }),

  update_container: (before, after) => {
    const container = object(before.container);
    const currency = object(after.changes).budget_currency ?? container.budget_currency ?? before.workspace_base_currency;
    return { caption: caption(container.name), rows: changeRows(CONTAINER_LABELS, container, object(after.changes), currency) };
  },
  update_member: (before, after) => {
    const member = object(before.member);
    return { caption: caption(member.display_name), rows: changeRows(MEMBER_LABELS, member, object(after.changes)) };
  },
  bulk_create_tasks: (before, after) => {
    const names = new Map(objects(before.assignees).map((a) => [a.member_id, a.display_name]));
    const tasks = objects(after.tasks);
    const rows = tasks.slice(0, MAX_LIST_ROWS).map((task, index) => {
      const who = task.assigned_to ? (names.get(task.assigned_to) ?? 'Assigned') : 'Unassigned';
      const parts = [String(task.title ?? 'Untitled task'), String(who)];
      if (present(task.due_date)) parts.push(`due ${shown('due_date', task.due_date)}`);
      return fresh(`Task ${index + 1}`, 'task', parts.join(' · '));
    });
    if (tasks.length > MAX_LIST_ROWS) rows.push(fresh('More tasks', 'count', tasks.length - MAX_LIST_ROWS));
    return { caption: caption(before.container_name), rows: [fresh('Tasks to create', 'count', tasks.length), ...rows] };
  },
  add_participants_batch: (before, after) => {
    const names = new Map(objects(before.members).map((m) => [m.workspace_member_id, m.display_name]));
    const people = objects(after.participants);
    const rows = people.slice(0, MAX_LIST_ROWS).map((person) => {
      const what = [
        person.money_enabled ? 'money' : null,
        person.tasks_enabled ? 'tasks' : null,
      ].filter(Boolean).join(' and ');
      const parts = [what ? `Takes part in ${what}` : 'Listed only'];
      if (present(person.role)) parts.push(`role: ${String(person.role)}`);
      return fresh(String(names.get(person.workspace_member_id) ?? 'Member'), 'summary', parts.join(' · '));
    });
    if (people.length > MAX_LIST_ROWS) rows.push(fresh('More members', 'count', people.length - MAX_LIST_ROWS));
    return { caption: caption(before.container_name), rows: uniqueLabels(rows) };
  },
  update_participant: (before, after) => {
    const participant = object(before.participant);
    return {
      caption: caption(participant.display_name, before.container_name),
      rows: changeRows(PARTICIPANT_LABELS, participant, after)
        .filter((row) => !row.before || plainText(row.before) !== plainText(row.after)),
    };
  },
  set_target: (before, after) => {
    const current = object(before.current_target);
    const scope = after.scope === 'recurring_base_target' ? 'The recurring base target' : "This event's target";
    const rows: CardRow[] = [
      withBefore({ label: 'Target', after: money(after.target_amount, after.target_currency) }, targetValue(current)),
      present(current.due_date) || present(after.due_date)
        ? change('Due date', 'due_date', current.due_date, after.due_date)
        : fresh('Due date', 'due_date', after.due_date),
      fresh('Applies to', 'scope', scope),
    ];
    if (num(after.existing_cycle_targets_unchanged) > 0) {
      rows.push(fresh('Cycle targets already generated',
        'summary', `${plural(after.existing_cycle_targets_unchanged, 'cycle target')} stay as they are`));
    }
    return { caption: caption(object(before.participant).display_name, before.container_name), rows };
  },
  override_cycle: (before, after) => {
    const type = String(after.override_type);
    const previous = object(after.previous_target);
    const next = object(after.new_target);
    const start = shown('cycle_start', after.cycle_start);
    const end = shown('cycle_end', after.cycle_end);
    const rows: CardRow[] = [
      fresh('Cycle', 'summary', `Cycle ${num(after.cycle_number)} · ${start} – ${end}`),
      fresh('Override', 'summary', OVERRIDE_TEXT[type] ?? humanise(type)),
    ];
    if (type !== 'pause_pool') {
      rows.push(withBefore({ label: 'Target', after: targetValue(next) ?? text('None') }, targetValue(previous)));
    }
    if (after.cycle_status_before !== after.cycle_status_after) {
      rows.push(change('Cycle status', 'status', after.cycle_status_before, after.cycle_status_after));
    }
    rows.push(fresh('Effect', 'summary', OVERRIDE_EFFECT_TEXT[String(after.effect)] ?? humanise(String(after.effect ?? ''))));
    rows.push(fresh('Reason', 'reason', after.reason));
    return {
      caption: caption(object(before.participant).display_name, before.container_name),
      rows,
    };
  },
  override_task_status: (before, after) => {
    const task = object(before.task);
    const next = object(after.task);
    const effect = object(after.effect);
    const rows: CardRow[] = [
      change('Status', 'status', task.status, next.status),
      fresh('Admin confirmation', 'summary', 'Left as it is'),
    ];
    if (present(next.completed_at)) rows.push(fresh('Marked completed', 'completed_at', next.completed_at));
    rows.push(fresh('Proof files', 'count', effect.proof_count));
    return { caption: caption(task.title, object(before.container).name), rows };
  },
  complete_container: (before, after) => {
    const container = object(before.container);
    const effects = object(after.effects);
    const left = object(effects.left_unchanged);
    const rows: CardRow[] = [
      change('Status', 'status', container.status ?? 'active', object(after.container).status),
      fresh('Completed', 'completed_at', object(after.container).completed_at),
    ];
    const milestone = object(effects.milestone);
    if (present(milestone.title)) rows.push(fresh('Milestone added', 'title', milestone.title));
    const notified = num(object(effects.notification).recipient_count);
    if (notified > 0) rows.push(fresh('Members notified', 'count', notified));
    rows.push(fresh('Left as they are', 'summary',
      kept([[left.open_task_count, 'open task'], [left.unsettled_entry_count, 'unsettled contribution']])));
    return { caption: caption(container.name), rows };
  },
  delete_container: (before, after) => {
    const container = object(before.container);
    const preserved = object(object(after.effects).preserved);
    return {
      caption: caption(container.name),
      rows: [
        fresh('Removal', 'summary', 'Hidden from normal views. An admin can restore it.'),
        fresh('Kept with it', 'summary', kept([
          [preserved.participant_count, 'participant'], [preserved.task_count, 'task'],
          [preserved.ledger_entry_count, 'contribution'],
        ])),
        fresh('Unsettled contributions', 'count', preserved.unsettled_entry_count),
      ],
    };
  },
  remove_participant: (before, after) => {
    const participant = object(after.participant);
    const effects = object(after.effects);
    const gone = object(effects.deleted_with_participant);
    const stays = object(effects.preserved);
    return {
      caption: caption(participant.display_name, participant.container_name),
      rows: [
        fresh('Removed from', 'summary', participant.container_name),
        fresh('Also deleted', 'summary', `${kept([[gone.target_count, 'target'], [gone.carry_forward_count, 'carry-forward']])}. This cannot be undone.`),
        fresh('Kept', 'summary', kept([[stays.unsettled_entry_count, 'unsettled contribution'], [stays.open_task_count, 'open task']])),
        fresh('Member account', 'summary', 'Not changed'),
      ],
    };
  },
  delete_member: (before, after) => {
    const member = object(after.member);
    const effects = object(after.effects);
    const stays = object(effects.preserved);
    const rows: CardRow[] = [
      fresh('Role', 'role', member.role),
      fresh('Workspace access', 'summary', 'Removed'),
      fresh('Kept', 'summary', kept([
        [stays.participation_count, 'participation'], [stays.open_task_count, 'open task'],
        [stays.unsettled_entry_count, 'unsettled contribution'], [stays.paid_entry_count, 'paid contribution'],
      ])),
    ];
    if (num(stays.managed_proxy_count) > 0) rows.push(fresh('Proxy members they manage', 'count', stays.managed_proxy_count));
    const notified = num(object(effects.notification).recipient_count);
    if (notified > 0) rows.push(fresh('People notified', 'count', notified));
    return { caption: caption(member.display_name), rows };
  },
  delete_task: (before, after) => {
    const task = object(after.task);
    const attachments = num(object(object(after.effects).attachments).attachment_count);
    const rows: CardRow[] = [
      fresh('Status', 'status', object(before.task).status ?? task.status),
      fresh('Removal', 'summary', 'Hidden from task views'),
    ];
    if (attachments > 0) rows.push(fresh('Attachments', 'summary', `${plural(attachments, 'file')} stay in storage`));
    return { caption: caption(task.title, task.container_name), rows };
  },
  delete_milestone: (before, after) => {
    const milestone = object(after.milestone);
    return {
      caption: caption(milestone.title),
      rows: [
        fresh('Date', 'milestone_date', milestone.milestone_date),
        fresh('Type', 'status', milestone.milestone_type),
        fresh('Removal', 'summary', 'Hidden from the timeline and dashboard'),
        fresh('Photos', 'summary', 'Left in place'),
      ],
    };
  },
  add_correction: (before, after) => ({
    caption: caption(before.contributor_display_name, before.container_name),
    rows: [
      { label: 'Original contribution', after: money(before.original_amount, before.original_currency) },
      { label: 'Correction', after: money(after.original_amount, after.original_currency) },
      fresh('Note', 'note', after.note),
      fresh('Payment method', 'payment_method', after.payment_method),
      fresh('Status', 'status', after.status),
    ],
  }),
  delete_ledger_entry: (before) => ({
    caption: caption(before.contributor_display_name, before.container_name),
    rows: [
      { label: 'Amount', after: money(before.original_amount, before.original_currency) },
      fresh('Status', 'status', before.status),
      fresh('Note', 'note', before.note),
      fresh('Proof records removed', 'count', objects(before.proofs).length),
    ],
  }),
  delete_proof: (before, after) => ({
    caption: caption(before.contributor_display_name, before.container_name),
    rows: [
      fresh('Proof file', 'name', object(after.removed_proof).name),
      fresh('Proofs remaining', 'count', after.proofs_remaining),
      { label: 'Contribution', after: money(before.original_amount, before.original_currency) },
      fresh('Contribution status', 'status', after.status),
    ],
  }),
  record_contribution_for_member: (before, after) => ({
    caption: caption(before.contributor_display_name, before.container_name),
    rows: [
      { label: 'Amount', after: money(after.original_amount, after.original_currency) },
      fresh('Payment method', 'payment_method', after.payment_method),
      fresh('Note', 'note', after.note),
      fresh('Status', 'status', after.status),
    ],
  }),
  create_group: (before, after) => {
    const names = new Map(objects(before.members).map((m) => [m.id, m.display_name]));
    const ids = Array.isArray(after.member_ids) ? after.member_ids : [];
    return {
      rows: [
        fresh('Name', 'name', after.name),
        fresh('Description', 'description', after.description),
        fresh('Members', 'summary', ids.length > 0 && ids.every((id) => names.has(id))
          ? joinNames(ids.map((id) => names.get(id)))
          : plural(after.initial_member_count, 'member')),
      ],
    };
  },
  update_group: (before, after) => {
    const fields = Array.isArray(after.changed_fields) ? after.changed_fields.map(String) : [];
    const next = object(after.after);
    const labels: Record<string, string> = { name: 'Name', description: 'Description' };
    return {
      caption: caption(before.name),
      rows: fields.filter((key) => labels[key]).map((key) => change(labels[key], key, before[key], next[key])),
    };
  },
  add_group_members: (before, after) => {
    const chosen = new Set(Array.isArray(after.member_ids) ? after.member_ids : []);
    const members = objects(before.members).filter((m) => chosen.has(m.id));
    const adding = members.filter((m) => !m.already_in_group).map((m) => m.display_name);
    const already = members.filter((m) => m.already_in_group).map((m) => m.display_name);
    const rows: CardRow[] = [fresh('Adding', 'summary', members.length > 0 ? joinNames(adding) : plural(after.to_add_count, 'member'))];
    if (num(after.already_in_group_count) > 0) {
      rows.push(fresh('Already in the group', 'summary', members.length > 0 ? joinNames(already) : plural(after.already_in_group_count, 'member')));
    }
    return { caption: caption(before.name), rows };
  },
  delete_group: (before, after) => ({
    caption: caption(before.name),
    rows: [
      fresh('Memberships removed', 'count', after.memberships_at_review),
      fresh('Members, containers and participants', 'summary', 'Not changed'),
    ],
  }),
  create_invite: (_before, after) => ({
    rows: [
      fresh('Valid for', 'summary', plural(after.expires_in_days, 'day')),
      fresh('Link', 'summary', 'Shown once, after you approve'),
    ],
  }),
  revoke_invite: (before) => ({
    caption: caption(before.created_by_name ? `Created by ${String(before.created_by_name)}` : undefined),
    rows: [
      change('Status', 'status', before.status, 'revoked'),
      fresh('Created', 'created_at', before.created_at),
      fresh('Expires', 'expires_at', before.expires_at),
    ],
  }),
};

export function presentProposal(proposal: Proposal): CardView {
  const build = BUILDERS[proposal.tool];
  return build ? build(proposal.before, proposal.after) : { rows: genericRows(proposal) };
}

const MEMBER_TOOLS = new Set(['update_member', 'delete_member', 'add_group_members', 'create_group', 'delete_group', 'remove_participant', 'remove_group_member']);
const MONEY_TOOLS = new Set([
  'add_correction', 'delete_ledger_entry', 'delete_proof', 'record_contribution_for_member',
  'confirm_ledger_entry', 'confirm_pending_payments', 'create_ledger_entry', 'set_target', 'override_cycle', 'complete_container', 'delete_container',
]);

/** Queries to refresh once a card has executed, so other pages show the change. */
export function invalidationKeys(tool: string, workspaceId: string): readonly (readonly unknown[])[] {
  if (tool === 'mark_notification_read' || tool === 'mark_all_notifications_read') return [KEYS.notifications()];
  if (tool === 'update_my_profile') return [KEYS.me(), KEYS.members(workspaceId)];
  if (tool === 'create_member') return [KEYS.members(workspaceId)];
  if (MEMBER_TOOLS.has(tool)) return [KEYS.workspace(workspaceId), KEYS.members(workspaceId), KEYS.engagement(workspaceId), KEYS.notifications()];
  if (MONEY_TOOLS.has(tool)) {
    return [KEYS.workspace(workspaceId), KEYS.engagement(workspaceId), ['contribution', workspaceId], KEYS.notifications()];
  }
  return [KEYS.workspace(workspaceId), KEYS.notifications()];
}

/** How much of a card shows before "Show all details". */
export const SUMMARY_ROWS = 3;
/** Text longer than this is clamped to two lines until the card is opened. */
export const LONG_TEXT = 90;

const emptyRow = (row: CardRow) => !row.before && row.after.kind === 'text' && row.after.text === '—';
const longRow = (row: CardRow) => row.after.kind === 'text' && row.after.text.length > LONG_TEXT;

/**
 * The rows a card shows before it is opened: up to three that carry a value,
 * in the builder's order. Empty fields and the rest wait behind the toggle.
 */
export function summaryRows(rows: CardRow[]): { shown: CardRow[]; more: number; clamped: boolean } {
  const shown = rows.filter((row) => !emptyRow(row)).slice(0, SUMMARY_ROWS);
  return { shown, more: rows.length - shown.length, clamped: shown.some(longRow) };
}
