// pwa/pushRoute.ts
//
// Maps a push notification's `data` payload (see
// backend/src/services/notification_delivery.service.js) to an in-app
// destination. Pure and dependency-free: it is bundled into the Firebase
// messaging service worker AND used by the page for foreground alerts.
//
// Only destinations that can be derived unambiguously from the payload
// are deep-linked. Notably legacy `ledger_entry` and `task` notifications
// carry an *entry/task* id, not the container id their pages are routed by,
// so they fall back to the notification inbox rather than a broken URL.
//
// Container notifications also carry the notification `type`, which picks
// the sub-page (tasks / ledger) exactly like the in-app notification list
// does: both go through containerPath() below.

export interface PushData {
  /** Notification type, e.g. 'task_assigned' or 'contribution_confirmed'. */
  type?: string;
  reference_type?: string;
  reference_id?: string;
  workspace_id?: string;
  notification_id?: string;
}

export interface PushTarget {
  /** In-app path, always starts with "/app/". */
  path: string;
  /** Workspace the notification belongs to, if known and well-formed. */
  workspaceId?: string;
}

/** Query param used to carry the workspace on a cold-start deep link. */
export const PUSH_WORKSPACE_PARAM = 'ws';

/** postMessage type the service worker sends to an already-open window. */
export const PUSH_NAVIGATE_MESSAGE = 'KITH_PUSH_NAVIGATE';

export const NOTIFICATIONS_PATH = '/app/notifications';

// UUIDs / slug-like ids only. Anything else is treated as absent so a
// malformed payload can never shape the destination path.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function safeId(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_ID.test(value) ? value : undefined;
}

/**
 * The page for a container notification: task_* opens the tasks page,
 * contribution_* the ledger, anything else the container itself. Shared with
 * the in-app notification list (utils/notificationLink) so a tap on a push and
 * a tap on the same notification in the app always land on the same page.
 * `id` must already be validated.
 */
export function containerPath(id: string, type: string | null | undefined): string {
  if (type?.startsWith('task_')) return `/app/containers/${id}/tasks`;
  // proof_uploaded: a payment proof was attached to a contribution - the ledger is where it is reviewed.
  if (type?.startsWith('contribution_') || type === 'proof_uploaded') return `/app/containers/${id}/ledger`;
  return `/app/containers/${id}`;
}

export function resolvePushTarget(data: PushData | null | undefined): PushTarget {
  const workspaceId = safeId(data?.workspace_id);
  const id = safeId(data?.reference_id);

  let path = NOTIFICATIONS_PATH;
  switch (data?.reference_type) {
    case 'container':
      if (id) path = containerPath(id, data?.type);
      break;
    case 'dispute':
      if (id) path = `/app/disputes/${id}`;
      break;
    case 'member':
      if (id) path = `/app/members/${id}`;
      break;
    case 'workspace':
      path = '/app/dashboard';
      break;
    default:
      break; // ledger_entry, task, unknown -> inbox
  }

  return workspaceId ? { path, workspaceId } : { path };
}

/** Relative URL (path + optional ?ws=) used to open a fresh window. */
export function toPushUrl(target: PushTarget): string {
  return target.workspaceId
    ? `${target.path}?${PUSH_WORKSPACE_PARAM}=${encodeURIComponent(target.workspaceId)}`
    : target.path;
}

export interface PushNavigateMessage {
  type: typeof PUSH_NAVIGATE_MESSAGE;
  target: PushTarget;
}

export function isPushNavigateMessage(value: unknown): value is PushNavigateMessage {
  const m = value as PushNavigateMessage | null;
  return !!m && typeof m === 'object' && m.type === PUSH_NAVIGATE_MESSAGE
    && !!m.target && typeof m.target.path === 'string' && m.target.path.startsWith('/app/');
}
