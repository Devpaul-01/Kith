import type { Notification } from '@/types/models';

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const NOTIFICATIONS_PATH = '/app/notifications';
export const DASHBOARD_PATH = '/app/dashboard';

/**
 * Where tapping an in-app notification should go.
 *
 * Contribution and task notifications reference their CONTAINER (the pages
 * for ledger/tasks are routed by container id), and the notification `type`
 * picks the sub-page.
 *
 * Notifications created before that change stored an entry or task id with
 * reference_type 'ledger_entry' / 'task'. Those ids can't be mapped to a
 * container on the client, so they open the notification list instead of a
 * URL that could never resolve.
 */
export function resolveNotificationLink(n: Pick<Notification, 'type' | 'reference_type' | 'reference_id'>): string {
  const id = n.reference_id && SAFE_ID.test(n.reference_id) ? n.reference_id : null;

  switch (n.reference_type) {
    case 'container': {
      if (!id) return DASHBOARD_PATH;
      if (n.type.startsWith('task_')) return `/app/containers/${id}/tasks`;
      if (n.type.startsWith('contribution_')) return `/app/containers/${id}/ledger`;
      return `/app/containers/${id}`;
    }
    case 'dispute':
      return id ? `/app/disputes/${id}` : DASHBOARD_PATH;
    case 'member':
      return id ? `/app/members/${id}` : DASHBOARD_PATH;
    case 'ledger_entry':
    case 'task':
      return NOTIFICATIONS_PATH; // legacy rows (see above)
    default:
      return DASHBOARD_PATH;
  }
}
