// Where to see what an executed assistant action created or changed.
import { ROUTES } from '@/router/routes';
import type { Proposal } from '@/types/agent';

export interface ResourceLink { to: string; label: string }

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag => (value && typeof value === 'object' ? (value as Bag) : {});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (...values: unknown[]) => values.find((v): v is string => typeof v === 'string' && UUID.test(v));

type Page = 'CONTAINER_DETAIL' | 'CONTAINER_LEDGER' | 'CONTAINER_TASKS' | 'CONTAINER_PARTICIPANTS' | 'CONTAINER_CYCLES';
const CONTAINER_PAGES: Array<[Page, string, string[]]> = [
  ['CONTAINER_DETAIL', 'Open it', ['create_container', 'update_container', 'complete_container', 'archive_container',
    'restore_container', 'convert_to_recurring', 'create_public_link']],
  ['CONTAINER_LEDGER', 'View payments', ['create_ledger_entry', 'record_contribution_for_member', 'confirm_ledger_entry',
    'confirm_pending_payments', 'add_correction', 'delete_ledger_entry', 'delete_proof']],
  ['CONTAINER_TASKS', 'View tasks', ['create_task', 'bulk_create_tasks', 'update_task', 'update_task_details',
    'admin_confirm_task', 'override_task_status', 'reassign_task', 'delete_task']],
  ['CONTAINER_PARTICIPANTS', 'View participants', ['add_participants', 'add_participants_batch', 'add_participants_from_group',
    'update_participant', 'remove_participant', 'set_target', 'remind_members']],
  ['CONTAINER_CYCLES', 'View cycles', ['override_cycle']],
];

// Milestones belong to the workspace, not to a container.
const TIMELINE: ResourceLink = { to: ROUTES.TIMELINE, label: 'View timeline' };

/** Pages the router only opens for admins; a member sent there lands on the dashboard. */
const ADMIN_ONLY = new Set<string>([ROUTES.CONTAINER_PARTICIPANTS, ROUTES.CONTAINER_CYCLES, ROUTES.GROUPS]);

/** Lists without a page per record. */
const FIXED: Record<string, ResourceLink> = {
  delete_member: { to: ROUTES.MEMBERS, label: 'View members' },
  create_group: { to: ROUTES.GROUPS, label: 'View groups' },
  update_group: { to: ROUTES.GROUPS, label: 'View groups' },
  add_group_members: { to: ROUTES.GROUPS, label: 'View groups' },
  remove_group_member: { to: ROUTES.GROUPS, label: 'View groups' },
  delete_group: { to: ROUTES.GROUPS, label: 'View groups' },
  create_milestone: TIMELINE,
  update_milestone: TIMELINE,
  delete_milestone: TIMELINE,
  update_my_profile: { to: ROUTES.SETTINGS_PROFILE, label: 'View settings' },
};

/** Null when there is nothing to open, for example after a container is deleted. */
export function resourceLink(proposal: Proposal, result?: unknown, isAdmin = true): ResourceLink | null {
  const { tool } = proposal;
  if (tool in FIXED) return !isAdmin && ADMIN_ONLY.has(FIXED[tool].to) ? null : FIXED[tool];
  const before = bag(proposal.before);
  const after = bag(result);
  const ids = bag(before.ids);
  const parameters = bag(proposal.parameters);
  const dispute = bag(before.dispute);

  if (tool === 'create_member' || tool === 'update_member') {
    const member = id(tool === 'create_member' ? proposal.id : bag(before.member).member_id, parameters.member_id);
    return member ? { to: ROUTES.MEMBER_DETAIL.replace(':id', member), label: 'View member' } : null;
  }
  if (tool === 'raise_dispute' || tool === 'resolve_dispute' || tool === 'add_dispute_note') {
    // Dispute pages are admin only. A member sees the disputed payment in the ledger.
    if (!isAdmin) {
      const where = id(before.container_id, parameters.container_id);
      return where ? { to: ROUTES.CONTAINER_LEDGER.replace(':id', where), label: 'View payments' } : null;
    }
    const found = id(dispute.dispute_id, bag(after.dispute).dispute_id, bag(after.dispute).id);
    return { to: found ? ROUTES.DISPUTE_DETAIL.replace(':id', found) : ROUTES.DISPUTES, label: 'View dispute' };
  }

  const page = CONTAINER_PAGES.find(([, , tools]) => tools.includes(tool));
  if (!page || (!isAdmin && ADMIN_ONLY.has(ROUTES[page[0]]))) return null;
  // A new container's ID is the card's own ID.
  const container = id(tool === 'create_container' ? proposal.id : undefined, ids.container_id, parameters.container_id,
    before.container_id, bag(before.container).container_id, bag(before.entry).container_id, after.container_id);
  return container ? { to: ROUTES[page[0]].replace(':id', container), label: page[1] } : null;
}
