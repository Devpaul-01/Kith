import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Flag } from 'lucide-react';
import { disputeService } from '@/services/dispute.service';
import { KEYS } from '@/constants/queryKeys';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Pagination } from '@/components/ui/Pagination';
import { Spinner } from '@/components/ui/Spinner';
import { cn } from '@/utils/cn';
import { timeAgo } from '@/utils/date';
import { formatCurrency } from '@/utils/currency';
import { userMessage } from '@/utils/errors';
import { outcomeDisplay } from '@/utils/dispute';
import type { Dispute, DisputeStatus } from '@/types/models';
import { Avatar } from '@/components/ui/Avatar';

const PER_PAGE = 20;
type Filter = DisputeStatus | 'all';
const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
];

export default function DisputeListPage() {
  const { workspaceId } = useWorkspace();
  // Filter and page belong to one workspace; switching workspace starts over.
  const [view, setView] = useState<{ workspaceId: string; filter: Filter; page: number }>({ workspaceId, filter: 'all', page: 1 });
  const { filter, page } = view.workspaceId === workspaceId ? view : { filter: 'all' as Filter, page: 1 };
  const show = (next: { filter?: Filter; page?: number }) => setView({ workspaceId, filter, page, ...next });

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: [...KEYS.disputes(workspaceId), 'list', filter, page],
    queryFn: () => disputeService.list(workspaceId, { page, per_page: PER_PAGE, ...(filter === 'all' ? {} : { status: filter }) }),
    enabled: !!workspaceId,
    staleTime: 30_000,
  });
  const disputes: Dispute[] = data?.disputes ?? [];
  const totalPages = data?.meta?.pagination?.total_pages ?? 1;

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto space-y-5">
      <h1 className="text-xl font-bold text-text-primary">Disputes</h1>

      <div className="flex gap-2" role="group" aria-label="Filter disputes by status">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={filter === f.value}
            onClick={() => show({ filter: f.value, page: 1 })}
            className={cn(
              'px-3 py-1.5 rounded-full text-sm font-medium border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              filter === f.value ? 'bg-primary text-white border-primary' : 'bg-white text-text-secondary border-border hover:border-primary',
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {isLoading && <div className="flex justify-center py-8"><Spinner /></div>}

      {/* A failed request must never read as "there are no disputes". */}
      {isError && <ErrorState message={userMessage(error, 'Could not load disputes. Please try again.')} onRetry={() => refetch()} />}

      {!isLoading && !isError && disputes.length === 0 && (
        <EmptyState
          icon={<Flag size={36} />}
          title={filter === 'all' ? 'No disputes' : `No ${filter} disputes`}
          description={filter === 'all' ? 'Everything looks good.' : undefined}
        />
      )}

      {!isError && disputes.length > 0 && (
        <ul className="space-y-3">
          {disputes.map((d) => {
            const outcome = outcomeDisplay(d);
            return (
              <li key={d.id}>
                <Link
                  to={`/app/disputes/${d.id}`}
                  className="block bg-white border border-border rounded-xl p-4 hover:border-primary transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-text-primary text-sm">
                        {d.original_amount != null ? `${formatCurrency(Number(d.original_amount), d.original_currency ?? '')} payment` : 'Payment'}
                        {' · raised by '}{d.raised_by_name && <Avatar src={d.raised_by_avatar_url} name={d.raised_by_name} size="xs" decorative className="align-middle mr-1" />}{d.raised_by_name ?? 'a former member'}
                      </p>
                      <p className="text-xs text-text-secondary mt-0.5 line-clamp-2 break-words">{d.reason}</p>
                      <p className="text-xs text-text-secondary mt-1">Raised {timeAgo(d.raised_at)}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <Badge status={d.status} />
                      {outcome && <Badge status={d.status} label={outcome.label} className={outcome.className} />}
                    </div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {!isError && <Pagination page={page} totalPages={totalPages} onPageChange={(p) => show({ page: p })} />}
    </div>
  );
}
