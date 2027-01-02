import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { milestoneService, type TimelineCursor, type TimelineItem } from '@/services/milestone.service';
import { userMessage } from '@/utils/errors';
import { KEYS } from '@/constants/queryKeys';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';
import { MilestoneCard } from '@/components/milestones/MilestoneCard';
import { ContainerCompletedCard } from '@/components/milestones/ContainerCompletedCard';
import { CreateMilestoneModal } from '@/components/milestones/CreateMilestoneModal';
import { Tabs } from '@/components/ui/Tabs';
import { Clock, Calendar, CheckCircle } from 'lucide-react';

type FilterType = 'all' | 'milestones' | 'completed';

export default function TimelinePage() {
  const { workspaceId } = useWorkspace();
  const isAdmin = useIsAdmin();
  const [showCreate, setShowCreate] = useState(false);
  const [filter, setFilter] = useState<FilterType>('all');

  const {
    data, error, isPending, isError, isSuccess, fetchStatus, refetch,
    hasNextPage, fetchNextPage, isFetchingNextPage, isFetchNextPageError,
  } = useInfiniteQuery({
    queryKey: KEYS.timeline(workspaceId),
    queryFn: ({ pageParam }) => milestoneService.getTimeline(workspaceId, pageParam),
    initialPageParam: undefined as TimelineCursor | undefined,
    getNextPageParam: (page) => (page.has_more ? page.next_cursor : undefined),
    staleTime: 300_000,
    // Photo links are signed for 15 minutes; renew them on a page left open.
    refetchInterval: 600_000,
  });

  // An entry whose date was edited between two page loads can appear on both.
  const items: TimelineItem[] = [
    ...new Map(
      (data?.pages ?? []).flatMap((page) => page.items).map((item) => [`${item.reference_type}-${item.reference_id}`, item]),
    ).values(),
  ];

  const offline = isPending && fetchStatus === 'paused';
  const isLoading = isPending && !offline;
  const loadFailed = !data && (isError || offline);

  const filteredItems = items.filter(item => {
    if (filter === 'milestones') return item.type === 'milestone';
    if (filter === 'completed') return item.type === 'container_completed';
    return true;
  });

  const tabs = [
    { id: 'all', label: 'All Events' },
    { id: 'milestones', label: 'Milestones' },
    { id: 'completed', label: 'Completed Events' },
  ];

  const stats = {
    total: items.length,
    milestones: items.filter(i => i.type === 'milestone').length,
    completed: items.filter(i => i.type === 'container_completed').length,
  };

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-text-primary">Timeline</h1>
          {data && <div className="flex items-center gap-3 mt-1 text-xs text-text-secondary">
            <span className="flex items-center gap-1">
              <Calendar size={12} /> {stats.total} {hasNextPage ? 'events loaded' : 'total events'}
            </span>
            <span className="flex items-center gap-1">
              <Clock size={12} /> {stats.milestones} milestones
            </span>
            <span className="flex items-center gap-1">
              <CheckCircle size={12} /> {stats.completed} completed
            </span>
          </div>}
        </div>
        {isAdmin && (
          <Button size="sm" onClick={() => setShowCreate(true)}>
            <Clock size={14} /> Add Milestone
          </Button>
        )}
      </div>

      {/* Tabs */}
      <Tabs tabs={tabs} activeTab={filter} onChange={(id) => setFilter(id as FilterType)} />

      {/* Loading */}
      {isLoading && (
        <div className="flex justify-center py-16" role="status" aria-label="Loading timeline">
          <Spinner size="lg" />
        </div>
      )}

      {/* Could not load at all */}
      {loadFailed && (
        <div role="alert">
          <EmptyState
            icon={<Clock size={36} />}
            title="We couldn't load your timeline"
            description={offline
              ? 'You appear to be offline. Check your connection and try again.'
              : userMessage(error, 'Something went wrong on our side. Your history has not been changed.')}
            action={<Button size="sm" onClick={() => refetch()}>Try again</Button>}
          />
        </div>
      )}

      {/* A refresh failed but earlier data is still on screen */}
      {data && isError && !isFetchNextPageError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-border p-3 text-sm text-text-secondary">
          <span>This list may be out of date. We couldn't refresh it.</span>
          <Button size="sm" variant="secondary" onClick={() => refetch()}>Try again</Button>
        </div>
      )}

      {data && filteredItems.length === 0 && hasNextPage && (
        <p className="py-6 text-center text-sm text-text-secondary">
          Nothing matches this filter in the entries loaded so far.
        </p>
      )}

      {/* Empty State */}
      {isSuccess && filteredItems.length === 0 && !hasNextPage && (
        <EmptyState
          icon={<Clock size={36} />}
          title={filter === 'all' ? 'No timeline events yet' : filter === 'milestones' ? 'No milestones yet' : 'No completed events yet'}
          description={
            filter === 'all'
              ? 'Complete containers or add milestones to build your family timeline.'
              : filter === 'milestones'
              ? 'Click "Add Milestone" to document important family moments.'
              : 'Complete containers to see them appear here.'
          }
          action={
            isAdmin && filter === 'milestones' ? (
              <Button size="sm" onClick={() => setShowCreate(true)}>
                <Clock size={14} /> Add Milestone
              </Button>
            ) : undefined
          }
        />
      )}

      {/* Timeline List */}
      {filteredItems.length > 0 && (
        <div className="relative">
          <div className="absolute left-5 top-0 bottom-0 w-0.5 bg-border" />
          <div className="space-y-6">
            {filteredItems.map((item) => (
              item.type === 'milestone' ? (
                <MilestoneCard
                  key={`${item.reference_type}-${item.reference_id}`}
                  milestone={{
                    id: item.reference_id,
                    workspace_id: workspaceId,
                    title: item.title,
                    description: item.description || undefined,
                    milestone_date: item.date.split('T')[0],
                    milestone_type: item.milestone_type,
                    photos: item.photos || [],
                    created_at: item.date,
                    updated_at: item.date,
                  }}
                  workspaceId={workspaceId}
                  isAdmin={isAdmin}
                />
              ) : (
                <ContainerCompletedCard key={`${item.reference_type}-${item.reference_id}`} item={item} />
              )
            ))}
          </div>
        </div>
      )}

      {hasNextPage && (
        <div className="flex flex-col items-center gap-2">
          {isFetchNextPageError && (
            <p role="alert" className="text-sm text-danger-text">We couldn't load older entries.</p>
          )}
          <Button variant="secondary" size="sm" loading={isFetchingNextPage} onClick={() => fetchNextPage()}>
            Load older
          </Button>
        </div>
      )}

      {/* Create Milestone Modal */}
      <CreateMilestoneModal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        workspaceId={workspaceId}
      />
    </div>
  );
}