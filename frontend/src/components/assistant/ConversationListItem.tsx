import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useRenameConversation } from '@/hooks/useAgentConversations';
import { useAgentTurnStore } from '@/store/agentTurnStore';
import type { ConversationSummary } from '@/types/agent';
import { cn } from '@/utils/cn';
import { ConversationMenu } from './ConversationMenu';
import { RenameField } from './RenameField';

export function ConversationListItem({ workspaceId, conversation, active, onNavigate, onDelete }: {
  workspaceId: string; conversation: ConversationSummary; active: boolean;
  onNavigate: () => void; onDelete: (id: string) => void;
}) {
  const live = useAgentTurnStore((s) => s.live?.requestedConversationId === conversation.id);
  const rename = useRenameConversation(workspaceId);
  const [editing, setEditing] = useState(false);

  return (
    <li className={cn('group flex items-center rounded-xl', active ? 'bg-primary-light' : 'hover:bg-slate-100')}
      data-testid="assistant-history-item">
      {editing ? (
        <div className="min-w-0 flex-1 p-1">
          <RenameField title={conversation.title} onCancel={() => setEditing(false)}
            onSave={(title) => { setEditing(false); rename.mutate({ id: conversation.id, title, previous: conversation.title }); }} />
        </div>
      ) : (
        <>
          <Link to={`/app/assistant/${conversation.id}`} onClick={onNavigate} title={conversation.title}
            aria-current={active ? 'page' : undefined}
            className={cn('flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-xl px-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
              active ? 'font-medium text-primary-hover' : 'text-text-primary')}>
            <span className="truncate">{conversation.title}</span>
            {live && (
              <span className="h-2 w-2 flex-shrink-0 rounded-full bg-accent">
                <span className="sr-only">Assistant is replying</span>
              </span>
            )}
          </Link>
          <ConversationMenu label={`Options for ${conversation.title}`} deleteDisabled={live}
            onRename={() => setEditing(true)} onDelete={() => onDelete(conversation.id)}
            className="[@media(pointer:fine)]:opacity-0 [@media(pointer:fine)]:group-hover:opacity-100 [@media(pointer:fine)]:group-focus-within:opacity-100 [@media(pointer:fine)]:data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100" />
        </>
      )}
    </li>
  );
}
