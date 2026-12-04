import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useDeleteConversation } from '@/hooks/useAgentConversations';

export function DeleteConversationModal({ workspaceId, conversationId, activeId, onClose }: {
  workspaceId: string; conversationId: string | null; activeId: string | null; onClose: () => void;
}) {
  const navigate = useNavigate();
  const remove = useDeleteConversation(workspaceId, (id) => { if (id === activeId) navigate('/app/assistant'); });
  return (
    <Modal open={conversationId !== null} onClose={onClose} size="sm" title="Delete this conversation?"
      description="Its messages will be removed. Approval cards that were already approved stay done.">
      <div className="flex justify-end gap-3 pt-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="danger" loading={remove.isPending}
          onClick={() => { if (conversationId) remove.mutate(conversationId, { onSettled: onClose }); }}>
          Delete
        </Button>
      </div>
    </Modal>
  );
}
