import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ConversationList } from './ConversationList';

export function ConversationSidebar({ workspaceId, activeId, onNewChat, onNavigate }: {
  workspaceId: string; activeId: string | null; onNewChat: () => void; onNavigate: () => void;
}) {
  return (
    <nav aria-label="Conversations" className="flex h-full min-h-0 flex-col bg-surface-card" data-testid="assistant-history">
      <div className="border-b border-border p-3">
        <Button variant="secondary" fullWidth onClick={onNewChat} className="min-h-[40px]">
          <Plus size={15} aria-hidden="true" />New chat
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ConversationList workspaceId={workspaceId} activeId={activeId} onNavigate={onNavigate} />
      </div>
    </nav>
  );
}
