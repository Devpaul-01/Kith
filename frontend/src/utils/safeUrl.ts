// utils/safeUrl.ts
//
// Second line of defence for URLs that originate from user-controlled data (outcome
// files, cover photos). The backend validates and rebuilds these on write, but rows
// stored before that fix may still hold anything, so every place that turns such a
// value into a link or <img src> must go through here. Only http(s) is ever allowed;
// `javascript:`, `data:`, `blob:` and friends return null.

export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  try {
    const url = new URL(value);
    const allowed = url.protocol === 'https:' || (import.meta.env.DEV && url.protocol === 'http:');
    return allowed ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Opens a user-supplied URL in a new tab, only if it is safe. Returns whether it opened. */
export function openSafeUrl(value: unknown): boolean {
  const safe = safeHttpUrl(value);
  if (!safe) return false;
  window.open(safe, '_blank', 'noopener,noreferrer');
  return true;
}
