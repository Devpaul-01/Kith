import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { KEYS } from '@/constants/queryKeys';
import showToast from '@/lib/toast';
import { agentService } from '@/services/agent.service';
import { conversationKey, useAgentTurnStore } from '@/store/agentTurnStore';
import type { ConversationList, ConversationPage } from '@/types/agent';
import { getErrorMessage } from '@/utils/errors';

type ListData = InfiniteData<ConversationList, string | undefined>;
type ConversationData = InfiniteData<ConversationPage, number | undefined>;

export function useAgentConversations(workspaceId: string) {
  return useInfiniteQuery({
    queryKey: KEYS.agentConversations(workspaceId),
    queryFn: ({ pageParam, signal }) => agentService.listConversations(workspaceId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    staleTime: 30_000,
    enabled: Boolean(workspaceId),
  });
}

export function useRenameConversation(workspaceId: string) {
  const qc = useQueryClient();
  const listKey = KEYS.agentConversations(workspaceId);

  const apply = (id: string, title: string) => {
    qc.setQueryData<ListData>(listKey, (data) => data && ({
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        conversations: page.conversations.map((c) => (c.id === id ? { ...c, title } : c)),
      })),
    }));
    qc.setQueryData<ConversationData>(KEYS.agentConversation(workspaceId, id), (data) => data && ({
      ...data,
      pages: data.pages.map((page) => ({ ...page, conversation: { ...page.conversation, title } })),
    }));
  };

  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string; previous: string }) =>
      agentService.renameConversation(workspaceId, id, title),
    onMutate: async ({ id, title }) => {
      await qc.cancelQueries({ queryKey: listKey });
      apply(id, title);
    },
    onError: (error, { id, previous }) => {
      apply(id, previous);
      showToast.error(getErrorMessage(error));
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: listKey, exact: true }); },
  });
}

export function useDeleteConversation(workspaceId: string, beforeRemove?: (id: string) => void) {
  const qc = useQueryClient();
  const listKey = KEYS.agentConversations(workspaceId);
  return useMutation({
    mutationFn: (id: string) => agentService.deleteConversation(workspaceId, id),
    onSuccess: (_result, id) => {
      // Leave the page first, so it does not ask for what was just deleted.
      beforeRemove?.(id);
      removeConversation(qc, workspaceId, id);
      void qc.invalidateQueries({ queryKey: listKey, exact: true });
    },
    onError: (error) => showToast.error(getErrorMessage(error)),
  });
}

export function removeConversation(
  qc: ReturnType<typeof useQueryClient>, workspaceId: string, id: string,
) {
  qc.setQueryData<ListData>(KEYS.agentConversations(workspaceId), (data) => data && ({
    ...data,
    pages: data.pages.map((page) => ({ ...page, conversations: page.conversations.filter((c) => c.id !== id) })),
  }));
  qc.removeQueries({ queryKey: KEYS.agentConversation(workspaceId, id), exact: true });
  useAgentTurnStore.getState().discard(conversationKey(id));
}
