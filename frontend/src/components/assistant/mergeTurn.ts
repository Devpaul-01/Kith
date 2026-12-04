import type { InfiniteData } from '@tanstack/react-query';
import type { ConversationPage, DisplayMessage, LocalTurn } from '@/types/agent';

/** Saved messages oldest to newest; pages arrive newest first. */
export function savedRows(data?: InfiniteData<ConversationPage, unknown>): DisplayMessage[] {
  if (!data) return [];
  const seen = new Set<string>();
  return [...data.pages].reverse().flatMap((page) => page.messages).filter((row) => {
    const key = `${row.turn_id}:${row.role}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A local turn is shown only until its saved rows arrive. */
export function unsavedTurn(rows: DisplayMessage[], local: LocalTurn | null | undefined): LocalTurn | null {
  if (!local) return null;
  return local.turnId && rows.some((row) => row.turn_id === local.turnId) ? null : local;
}
