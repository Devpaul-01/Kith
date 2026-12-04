import { useInfiniteQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { AGENT_LIMITS } from '@/constants/agent';
import { KEYS } from '@/constants/queryKeys';
import { agentService } from '@/services/agent.service';
import { useAgentTurnStore } from '@/store/agentTurnStore';
import { parseApiError } from '@/utils/errors';

export function isConversationMissing(error: unknown): boolean {
  if (!error) return false;
  const { code, status } = parseApiError(error);
  // A malformed id in the URL is as unknown as a deleted one.
  return code === 'AGENT_CONVERSATION_NOT_FOUND' || (status === 400 && code === 'VALIDATION_FAILED');
}

export function useAgentConversation(workspaceId: string, conversationId: string | null) {
  const liveHere = useAgentTurnStore((s) => s.live?.requestedConversationId === conversationId);
  const busySince = useRef<number | null>(null);

  return useInfiniteQuery({
    queryKey: KEYS.agentConversation(workspaceId, conversationId ?? ''),
    queryFn: ({ pageParam, signal }) =>
      agentService.getConversation(workspaceId, conversationId as string, pageParam, signal),
    initialPageParam: undefined as number | undefined,
    // "Next" pages are older messages.
    getNextPageParam: (page) => (page.next_cursor ? Number(page.next_cursor) : undefined),
    staleTime: 30_000,
    enabled: Boolean(workspaceId && conversationId),
    retry: (count, error) => !isConversationMissing(error) && count < 2,
    // Another tab or device holds the turn: check until it is released.
    refetchInterval: (query) => {
      const busy = query.state.data?.pages[0]?.conversation.busy;
      if (!busy || liveHere) { busySince.current = null; return false; }
      busySince.current ??= Date.now();
      return Date.now() - busySince.current < AGENT_LIMITS.busyPollMaxMs ? AGENT_LIMITS.busyPollMs : false;
    },
  });
}
