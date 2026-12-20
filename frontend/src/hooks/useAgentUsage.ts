import { useQuery } from '@tanstack/react-query';
import { KEYS } from '@/constants/queryKeys';
import { agentService } from '@/services/agent.service';

/** How much of the assistant allowance is used. Refreshed after each reply by the turn store. */
export function useAgentUsage(workspaceId: string) {
  return useQuery({
    queryKey: KEYS.agentUsage(workspaceId),
    queryFn: ({ signal }) => agentService.usage(workspaceId, signal),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    // A usage figure is a convenience: never retry loudly or block the chat on it.
    retry: false,
    enabled: Boolean(workspaceId),
  });
}
