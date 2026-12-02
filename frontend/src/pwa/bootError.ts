/**
 * Why did loading the signed-in user fail at startup?
 *  - 'auth':        the server said this session is not valid (401/403). Only
 *                   then should the stored session be discarded.
 *  - 'unreachable': no response at all (offline, DNS, timeout, CORS) or a
 *                   server error (5xx). The session is probably fine; throwing
 *                   it away would sign someone out just because they opened
 *                   the installed app on a train.
 */
export type BootFailure = 'auth' | 'unreachable';

export function classifyBootError(err: unknown): BootFailure {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  return status === 401 || status === 403 ? 'auth' : 'unreachable';
}
