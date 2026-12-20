import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { AGENT_LIMITS } from '@/constants/agent';
import { KEYS } from '@/constants/queryKeys';
import { isConversationMissing, useAgentConversation } from '@/hooks/useAgentConversation';
import { removeConversation, useAgentConversations } from '@/hooks/useAgentConversations';
import { useWorkspace } from '@/hooks/useWorkspace';
import showToast from '@/lib/toast';
import { conversationKey, deriveTitle, useAgentTurnStore } from '@/store/agentTurnStore';
import { Composer } from './Composer';
import { ConversationHeader } from './ConversationHeader';
import { EmptyConversation } from './EmptyConversation';
import { LiveAnnouncer } from './LiveAnnouncer';
import { MessageList } from './MessageList';
import { savedRows } from './mergeTurn';

function Loading() {
  return (
    <div className="mx-auto w-full max-w-3xl flex-1 space-y-7 px-4 pt-5 sm:px-6" data-testid="assistant-loading" aria-busy="true">
      {[0, 1].map((turn) => (
        <div key={turn} className="space-y-3">
          <Skeleton className="ml-auto h-10 w-1/2 rounded-[18px]" />
          <div className="flex gap-3">
            <Skeleton className="hidden h-6 w-6 flex-shrink-0 rounded-[7px] sm:block" />
            <div className="flex-1 space-y-2.5 pt-1">
              <Skeleton className="h-3.5 w-11/12" />
              <Skeleton className="h-3.5 w-4/5" />
              <Skeleton className="h-3.5 w-2/5" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ConversationPane({ conversationId, onOpenHistory, onNewChat }: {
  conversationId: string | null; onOpenHistory: () => void; onNewChat: () => void;
}) {
  const { workspaceId, workspace } = useWorkspace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const key = conversationKey(conversationId);
  const query = useAgentConversation(workspaceId, conversationId);
  const list = useAgentConversations(workspaceId);
  const live = useAgentTurnStore((s) => s.live);
  const problem = useAgentTurnStore((s) => s.problems[key]);
  const liveHere = live !== null && conversationKey(live.requestedConversationId) === key;
  const local = liveHere ? live : problem;

  const data = conversationId ? query.data : undefined;
  const conversation = data?.pages[0]?.conversation;
  const rows = savedRows(data);
  const title = conversation?.title;
  const busy = Boolean(conversation?.busy) && !liveHere;
  const full = (conversation?.turn_count ?? 0) >= AGENT_LIMITS.conversationTurns
    || problem?.error?.code === 'AGENT_CONVERSATION_FULL';

  const gone = conversationId !== null
    && (isConversationMissing(query.error) || problem?.error?.code === 'AGENT_CONVERSATION_NOT_FOUND');
  useEffect(() => {
    if (!gone || !conversationId) return;
    showToast.error('That conversation was deleted.');
    navigate('/app/assistant', { replace: true });
    removeConversation(qc, workspaceId, conversationId);
    void qc.invalidateQueries({ queryKey: KEYS.agentConversations(workspaceId), exact: true });
  }, [gone]);

  // The title of the conversation holding a reply, for the composer's notice.
  const elsewhere = live && !liveHere
    ? list.data?.pages.flatMap((page) => page.conversations).find((c) => c.id === live.requestedConversationId)?.title
      ?? deriveTitle(live.message)
    : undefined;

  const loading = conversationId !== null && query.isPending && !local;
  const failed = conversationId !== null && query.isError && !query.data && !gone;
  const empty = rows.length === 0 && !local && !loading && !failed;

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-surface-page">
      <ConversationHeader workspaceId={workspaceId} conversationId={conversationId} title={title}
        onOpenHistory={onOpenHistory} onNewChat={onNewChat} />
      {loading && <Loading />}
      {failed && (
        <div className="flex-1"><ErrorState message="This conversation couldn't be loaded." onRetry={() => void query.refetch()} /></div>
      )}
      {empty && (
        <EmptyConversation workspaceName={workspace?.name} disabled={live !== null}
          onPick={(prompt) => {
            if (prompt.mode === 'send') { void useAgentTurnStore.getState().send({ workspaceId, conversationId, message: prompt.text }); return; }
            // A draft needs details only the person has: put it in the composer for them to finish.
            useAgentTurnStore.getState().setDraft(key, prompt.text);
            setTimeout(() => {
              const field = document.getElementById('assistant-composer') as HTMLTextAreaElement | null;
              field?.focus();
              field?.setSelectionRange(prompt.text.length, prompt.text.length);
            }, 0);
          }} />
      )}
      {!loading && !failed && !empty && (
        <MessageList key={key} workspaceId={workspaceId} conversationId={conversationId} rows={rows}
          hasOlder={Boolean(conversationId && query.hasNextPage)} loadingOlder={query.isFetchingNextPage}
          onLoadOlder={() => void query.fetchNextPage()} busy={busy}
          onReload={() => { useAgentTurnStore.getState().discard(key); void query.refetch(); }} />
      )}
      <LiveAnnouncer conversationKey={key} />
      <Composer workspaceId={workspaceId} conversationId={conversationId} busy={busy} full={full}
        loading={loading || failed} liveTitle={elsewhere} onNewChat={onNewChat} />
    </div>
  );
}
