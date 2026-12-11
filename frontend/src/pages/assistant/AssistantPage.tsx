import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ConversationPane } from '@/components/assistant/ConversationPane';
import { ConversationSidebar } from '@/components/assistant/ConversationSidebar';
import { HistorySheet } from '@/components/assistant/HistorySheet';
import { focusComposer } from '@/components/assistant/TurnProblem';
import { useWorkspace } from '@/hooks/useWorkspace';
import { NEW_CONVERSATION, useAgentTurnStore } from '@/store/agentTurnStore';

export default function AssistantPage() {
  const conversationId = useParams().conversationId ?? null;
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const [historyOpen, setHistoryOpen] = useState(false);

  // A send interrupted by a page refresh is offered again.
  useEffect(() => { if (workspaceId) useAgentTurnStore.getState().recover(workspaceId); }, [workspaceId]);

  // A new conversation gets its address once its first reply is saved.
  useEffect(() => useAgentTurnStore.subscribe((state, previous) => {
    const { settled } = state;
    if (settled && settled !== previous.settled && settled.requestedConversationId === null && conversationId === null) {
      navigate(`/app/assistant/${settled.conversationId}`, { replace: true });
    }
  }), [conversationId, navigate]);

  const newChat = useCallback(() => {
    useAgentTurnStore.getState().discard(NEW_CONVERSATION);
    setHistoryOpen(false);
    navigate('/app/assistant');
    focusComposer();
  }, [navigate]);

  const sidebar = (
    <ConversationSidebar workspaceId={workspaceId} activeId={conversationId} onNewChat={newChat}
      onNavigate={() => setHistoryOpen(false)} />
  );

  return (
    <div className="flex h-full overflow-hidden" data-testid="assistant-page">
      {/* The history gets its own column from 1280px; below that it opens as a sheet, so the conversation keeps its width. */}
      <div className="hidden w-72 flex-shrink-0 border-r border-border xl:block">{sidebar}</div>
      <ConversationPane conversationId={conversationId} onOpenHistory={() => setHistoryOpen(true)} onNewChat={newChat} />
      <HistorySheet open={historyOpen} onOpenChange={setHistoryOpen}>{sidebar}</HistorySheet>
    </div>
  );
}
