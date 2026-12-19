// After signing in, go back to the page the person originally asked for.
// ProtectedRoute sends signed-out visitors to /login with `state.from` set to
// the location they tried to open.

interface FromLocation { pathname?: unknown; search?: unknown; hash?: unknown }

/**
 * The in-app path to return to, or null. Only same-origin paths inside the app
 * (/app/...) qualify: this value comes from router state, and sending someone
 * to an arbitrary address after login would be an open redirect.
 */
export function returnPathFrom(state: unknown): string | null {
  const from = (state as { from?: FromLocation } | null)?.from;
  if (!from || typeof from.pathname !== 'string') return null;

  const { pathname } = from;
  if (!pathname.startsWith('/app/') || pathname.startsWith('//') || pathname.includes('\\')) return null;

  const search = typeof from.search === 'string' && from.search.startsWith('?') ? from.search : '';
  const hash = typeof from.hash === 'string' && from.hash.startsWith('#') ? from.hash : '';
  return `${pathname}${search}${hash}`;
}
