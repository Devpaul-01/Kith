import { differenceInCalendarDays, parseISO } from 'date-fns';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { useAgentConversations } from '@/hooks/useAgentConversations';
import type { ConversationSummary } from '@/types/agent';
import { ConversationListItem } from './ConversationListItem';
import { DeleteConversationModal } from './DeleteConversationModal';

const GROUPS = ['Today', 'Yesterday', 'Previous 7 days', 'Older'] as const;

export function groupLabel(lastMessageAt: string, now = new Date()): (typeof GROUPS)[number] {
  const days = differenceInCalendarDays(now, parseISO(lastMessageAt));
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return days <= 7 ? 'Previous 7 days' : 'Older';
}

export function ConversationList({ workspaceId, activeId, onNavigate }: {
  workspaceId: string; activeId: string | null; onNavigate: () => void;
}) {
  const query = useAgentConversations(workspaceId);
  const [deleting, setDeleting] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  useEffect(() => {
    if (!hasNextPage || !sentinel.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
    });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (query.isPending) {
    return <div className="space-y-2 p-3">{[0, 1, 2, 3].map((n) => <Skeleton key={n} className="h-9 w-full" />)}</div>;
  }
  if (query.isError && !query.data) {
    return (
      <div className="space-y-2 p-4 text-center">
        <p className="text-sm text-text-secondary">Your conversations couldn't be loaded.</p>
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>Try again</Button>
      </div>
    );
  }

  const conversations: ConversationSummary[] = query.data?.pages.flatMap((page) => page.conversations) ?? [];
  if (conversations.length === 0) {
    return <p className="px-4 py-6 text-sm text-text-secondary">No conversations yet. Your chats will appear here.</p>;
  }

  return (
    <div className="px-2 pb-3">
      {GROUPS.map((group) => {
        const items = conversations.filter((c) => groupLabel(c.last_message_at) === group);
        if (items.length === 0) return null;
        return (
          <section key={group} aria-label={group}>
            <h3 className="px-3 pb-1 pt-3 text-xs font-medium text-text-secondary">{group}</h3>
            <ul className="space-y-0.5">
              {items.map((conversation) => (
                <ConversationListItem key={conversation.id} workspaceId={workspaceId} conversation={conversation}
                  active={conversation.id === activeId} onNavigate={onNavigate} onDelete={setDeleting} />
              ))}
            </ul>
          </section>
        );
      })}
      {hasNextPage && (
        <div ref={sentinel} className="flex justify-center pt-2">
          <Button size="sm" variant="ghost" loading={isFetchingNextPage} onClick={() => void fetchNextPage()}>Load more</Button>
        </div>
      )}
      <DeleteConversationModal workspaceId={workspaceId} conversationId={deleting} activeId={activeId}
        onClose={() => setDeleting(null)} />
    </div>
  );
}
