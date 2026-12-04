// The one place conversation text touches browser storage: a session-scoped
// note of the send in flight, so a page refresh does not silently lose it.
import { AGENT_LIMITS, OUTBOUND_KEY } from '@/constants/agent';
import type { TurnSelection } from '@/types/agent';

export interface OutboundRecord {
  workspaceId: string;
  conversationId: string | null;
  /** Set once the server reports the turn, so a saved reply can be recognised. */
  startedConversationId: string | null;
  turnId: string | null;
  clientTurnId: string;
  message: string;
  selection?: TurnSelection;
  at: number;
}

export function readOutbound(): OutboundRecord | null {
  try {
    const raw = sessionStorage.getItem(OUTBOUND_KEY);
    if (!raw) return null;
    const record = JSON.parse(raw) as OutboundRecord;
    if (typeof record?.clientTurnId !== 'string' || typeof record.message !== 'string') return null;
    return Date.now() - record.at < AGENT_LIMITS.outboundMaxAgeMs ? record : null;
  } catch {
    return null;
  }
}

export function writeOutbound(record: OutboundRecord): void {
  try { sessionStorage.setItem(OUTBOUND_KEY, JSON.stringify(record)); } catch { /* storage unavailable */ }
}

/** With an id, removes the record only if it belongs to that send. */
export function clearOutbound(clientTurnId?: string): void {
  try {
    if (clientTurnId && readOutbound()?.clientTurnId !== clientTurnId) return;
    sessionStorage.removeItem(OUTBOUND_KEY);
  } catch { /* storage unavailable */ }
}
