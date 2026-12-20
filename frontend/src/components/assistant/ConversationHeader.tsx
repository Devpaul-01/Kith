import { History, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRenameConversation } from '@/hooks/useAgentConversations';
import { useAgentTurnStore } from '@/store/agentTurnStore';
import { ConversationMenu } from './ConversationMenu';
import { DeleteConversationModal } from './DeleteConversationModal';
import { RenameField } from './RenameField';
import { UsagePanel } from './UsagePanel';

const icon = 'flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg text-text-secondary hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 xl:hidden';

export function ConversationHeader({ workspaceId, conversationId, title, onOpenHistory, onNewChat }: {
  workspaceId: string; conversationId: string | null; title?: string;
  onOpenHistory: () => void; onNewChat: () => void;
}) {
  const live = useAgentTurnStore((s) => conversationId !== null && s.live?.requestedConversationId === conversationId);
  const rename = useRenameConversation(workspaceId);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => setEditing(false), [conversationId]);

  return (
    <div className="flex min-h-[52px] items-center gap-1 border-b border-border bg-surface-card px-2 xl:px-6">
      <button type="button" aria-label="Conversation history" onClick={onOpenHistory} className={icon}>
        <History size={18} aria-hidden="true" />
      </button>
      {editing && conversationId && title ? (
        <RenameField title={title} onCancel={() => setEditing(false)}
          onSave={(next) => { setEditing(false); rename.mutate({ id: conversationId, title: next, previous: title }); }} />
      ) : (
        <h1 className="min-w-0 flex-1 truncate px-1 text-sm font-semibold text-text-primary" title={title}>
          {title ?? 'Kith Assistant'}
        </h1>
      )}
      <UsagePanel workspaceId={workspaceId} />
      <button type="button" aria-label="New chat" onClick={onNewChat} className={icon}>
        <Plus size={18} aria-hidden="true" />
      </button>
      {conversationId && title && (
        <ConversationMenu label="Conversation options" deleteDisabled={live}
          onRename={() => setEditing(true)} onDelete={() => setDeleting(true)} />
      )}
      <DeleteConversationModal workspaceId={workspaceId} conversationId={deleting ? conversationId : null}
        activeId={conversationId} onClose={() => setDeleting(false)} />
    </div>
  );
}
