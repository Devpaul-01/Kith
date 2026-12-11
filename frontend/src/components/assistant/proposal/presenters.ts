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
};

export function outcomeLine(proposal: Proposal): string {
  if (proposal.tool === 'update_task') {
    return proposal.after.status === 'completed' ? 'Task marked completed' : 'Task set to in progress';
  }
  return PROPOSAL_TOOLS[proposal.tool]?.outcome ?? 'The change was made';
}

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
const DATE_KEYS = /(_date|_at|date_of_birth)$/;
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

function genericRows(proposal: Proposal): CardRow[] {
  return Object.entries(proposal.after)
    .filter(([key, value]) => !hiddenKey(key) && (value === null || typeof value !== 'object' || Array.isArray(value)))
    .map(([key, value]) => {
      const had = Object.prototype.hasOwnProperty.call(proposal.before, key);
      return had ? change(humanise(key), key, proposal.before[key], value) : fresh(humanise(key), key, value);
    });
}

const BUILDERS: Record<string, (before: Data, after: Data) => CardView> = {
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
};

export function presentProposal(proposal: Proposal): CardView {
  const build = BUILDERS[proposal.tool];
  return build ? build(proposal.before, proposal.after) : { rows: genericRows(proposal) };
}

/** Queries to refresh once a card has executed, so other pages show the change. */
export function invalidationKeys(tool: string, workspaceId: string): readonly (readonly unknown[])[] {
  if (tool === 'mark_notification_read' || tool === 'mark_all_notifications_read') return [KEYS.notifications()];
  if (tool === 'update_my_profile') return [KEYS.me(), KEYS.members(workspaceId)];
  if (tool === 'create_member') return [KEYS.members(workspaceId)];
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
