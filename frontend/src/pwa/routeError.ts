/**
 * Classifies an error thrown while rendering/loading a route.
 *
 * A lazy route chunk that can't be fetched is the one failure that is not a
 * bug in Kith: either the device is offline and never downloaded that page,
 * or a deploy removed the chunk an old tab was about to load. Both are fixed
 * by reconnecting / reloading, and both deserve a plain explanation rather
 * than a stack trace.
 */
export type RouteFailure = 'offline' | 'outdated' | 'other';

// The message differs per browser: Chromium, Firefox, Safari, and webpack-style loaders.
const CHUNK_LOAD_PATTERNS = [
  /failed to fetch dynamically imported module/i,   // Chromium
  /error loading dynamically imported module/i,     // Firefox
  /importing a module script failed/i,              // Safari
  /loading (css )?chunk [\w-]+ failed/i,            // webpack-style
  /unable to preload css/i,                         // Vite CSS preload
];

export function isChunkLoadError(err: unknown): boolean {
  const e = err as { message?: unknown; name?: unknown } | null;
  const text = `${typeof e?.name === 'string' ? e.name : ''} ${typeof e?.message === 'string' ? e.message : ''}`;
  return e?.name === 'ChunkLoadError' || CHUNK_LOAD_PATTERNS.some((p) => p.test(text));
}

export function classifyRouteError(err: unknown, online: boolean): RouteFailure {
  if (!isChunkLoadError(err)) return 'other';
  return online ? 'outdated' : 'offline';
}
