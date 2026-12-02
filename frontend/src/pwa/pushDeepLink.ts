import { PUSH_WORKSPACE_PARAM } from './pushRoute';

/**
 * Cold-start half of opening a push notification. When no Kith window was
 * open, the service worker opens `/app/...?ws=<workspaceId>`. Called once the
 * user's memberships are known (and before the router renders), this switches
 * to that workspace if, and only if, the user belongs to it, then removes the
 * param so it doesn't linger in the URL, history, or shared links.
 *
 * @returns the workspace id that was applied, if any
 */
export function consumePushWorkspaceParam(
  memberships: ReadonlyArray<{ workspace_id: string }>,
  setActive: (workspaceId: string) => void,
  loc: Location = window.location,
  hist: History = window.history,
): string | null {
  const url = new URL(loc.href);
  const ws = url.searchParams.get(PUSH_WORKSPACE_PARAM);
  if (ws === null) return null;

  const allowed = memberships.some((m) => m.workspace_id === ws);
  if (allowed) setActive(ws);

  url.searchParams.delete(PUSH_WORKSPACE_PARAM);
  hist.replaceState(hist.state, '', `${url.pathname}${url.search}${url.hash}`);
  return allowed ? ws : null;
}
