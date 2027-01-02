import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { containerService } from '@/services/container.service';
import { KEYS } from '@/constants/queryKeys';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { Spinner } from '@/components/ui/Spinner';
import { Card } from '@/components/ui/Card';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { CurrencyAmount } from '@/components/ui/CurrencyAmount';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { sumMoney } from '@/utils/money';
import { Avatar } from '@/components/ui/Avatar';

// Type for the API response from getSummary
interface SummaryParticipant {
  member_id: string;
  display_name: string;
  avatar_url?: string | null;
  is_proxy?: boolean;
  role: string;
  status: 'paid' | 'partial' | 'overdue' | 'pending' | 'no_target';
  // For admins only (extra fields)
  current_target?: {
    amount: number;
    currency: string;
    due_date: string | null;
  };
  confirmed_paid_base?: number;
  pending_paid_base?: number;
  outstanding_base?: number;
}

interface SummaryApiResponse {
  container: {
    id: string;
    name: string;
    status: string;
    budget_target: number | null;
    budget_currency: string | null;
    enable_money: boolean;
  };
  total_expected_base: number;
  total_confirmed_base: number;
  total_pending_base: number;
  total_spent_base?: number;
  balance_base?: number;
  progress_pct: number | null;
  participants: SummaryParticipant[];
}

export default function ContainerSummaryPage() {
  const { id: containerId } = useParams<{ id: string }>();
  const { workspaceId } = useWorkspace();
  const workspaceCurrency = useWorkspaceStore(s => s.workspace?.base_currency);
  const isAdmin = useIsAdmin();

  const { data, isLoading, error } = useQuery({
    queryKey: KEYS.summary(workspaceId, containerId!),
    queryFn: () => containerService.getSummary(workspaceId, containerId!),
    enabled: !!containerId && !!workspaceId,
  });

  const raw = data as SummaryApiResponse | undefined;

  if (isLoading) {
    return (
      <div className="flex justify-center py-8">
        <Spinner />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 text-center text-destructive">
        Failed to load summary. Please try again.
      </div>
    );
  }

  if (!raw || !raw.container) {
    return (
      <div className="p-6 text-center text-text-secondary">
        No summary data available.
      </div>
    );
  }

  const { container, participants = [] } = raw;
  // Pools/events without a budget have no budget_currency; fall back to the workspace's single currency, not USD.
  const currency = container.budget_currency ?? workspaceCurrency ?? 'USD';
  const hasMoneyTracking = container.enable_money;

  // Calculate participant status counts
  const paidCount = participants.filter(p => p.status === 'paid').length;
  const partCount = participants.filter(p => p.status === 'partial').length;
  const unpaidCount = participants.filter(p => ['pending', 'overdue'].includes(p.status)).length;
  const noTargetCount = participants.filter(p => p.status === 'no_target').length;
  const participantCount = participants.length;

  // Group totals come from the server (same for every viewer). Per-person
  // figures below are only shown to admins and to the person themselves.
  const totalExpected = raw.total_expected_base;
  const totalConfirmed = raw.total_confirmed_base;
  const totalPending = raw.total_pending_base;
  const totalSpent = raw.total_spent_base ?? 0;
  const balance = raw.balance_base ?? totalConfirmed - totalSpent;

  // Calculate progress percentage
  let progressPct = raw.progress_pct;
  if (progressPct === null && totalExpected > 0) {
    progressPct = Math.round((totalConfirmed / totalExpected) * 100);
  }

  return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto space-y-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold text-text-primary">Summary</h2>
        {!hasMoneyTracking && (
          <span className="text-xs text-text-secondary bg-surface px-2 py-1 rounded-full">
            Money tracking disabled
          </span>
        )}
      </div>

      <Card className="space-y-4">
        {/* Money grid - only show if money tracking is enabled */}
        {hasMoneyTracking ? (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div className="bg-blue-50 rounded-lg p-3 min-w-0">
                <p className="text-xs text-blue-700 font-medium">Pledged</p>
                <p className="text-xl font-bold text-blue-800 break-words">
                  <CurrencyAmount amount={totalExpected} currency={currency} />
                </p>
                <p className="text-xs text-blue-700 mt-0.5">Total targets set</p>
              </div>

              <div className="bg-green-50 rounded-lg p-3 min-w-0">
                <p className="text-xs text-green-700 font-medium">Paid</p>
                <p className="text-xl font-bold text-green-800 break-words">
                  <CurrencyAmount amount={totalConfirmed} currency={currency} />
                </p>
                <p className="text-xs text-green-700 mt-0.5">Confirmed by an admin</p>
              </div>

              <div className="bg-yellow-50 rounded-lg p-3 min-w-0">
                <p className="text-xs text-yellow-800 font-medium">Awaiting confirmation</p>
                <p className="text-xl font-bold text-yellow-900 break-words">
                  <CurrencyAmount amount={totalPending} currency={currency} />
                </p>
                <p className="text-xs text-yellow-800 mt-0.5">Recorded, not yet confirmed</p>
              </div>

              <div className="bg-purple-50 rounded-lg p-3 min-w-0">
                <p className="text-xs text-purple-700 font-medium">Balance</p>
                <p className="text-xl font-bold text-purple-800 break-words">
                  <CurrencyAmount amount={balance} currency={currency} />
                </p>
                <p className="text-xs text-purple-700 mt-0.5">
                  {totalSpent > 0 ? <>Paid minus <CurrencyAmount amount={totalSpent} currency={currency} /> spent</> : 'Paid minus spent'}
                </p>
              </div>
            </div>

            {/* Progress bar */}
            {progressPct !== null && (
              <div className="pt-2">
                <ProgressBar value={progressPct} showLabel />
              </div>
            )}
          </>
        ) : (
          // Show simple participant count when money tracking is disabled
          <div className="text-center py-6">
            <p className="text-text-secondary">Money tracking is not enabled for this container.</p>
            <p className="text-sm text-text-secondary mt-1">
              {participantCount} participant{participantCount !== 1 ? 's' : ''} in this container.
            </p>
          </div>
        )}

        {/* Status breakdown - only show if there are participants */}
        {participantCount > 0 && hasMoneyTracking && (
          <div className="grid grid-cols-3 gap-2 text-xs pt-2">
            <div className="bg-green-100 rounded-lg p-2 text-center">
              <p className="text-green-900 font-bold text-lg">{paidCount}</p>
              <p className="text-green-800 text-xs">Paid in full</p>
            </div>
            <div className="bg-yellow-100 rounded-lg p-2 text-center">
              <p className="text-yellow-900 font-bold text-lg">{partCount}</p>
              <p className="text-yellow-800 text-xs">Part paid</p>
            </div>
            <div className="bg-gray-100 rounded-lg p-2 text-center">
              <p className="text-gray-900 font-bold text-lg">{unpaidCount}</p>
              <p className="text-gray-800 text-xs">Not yet paid</p>
            </div>
          </div>
        )}

        {/* Participant list for admins */}
        {isAdmin && participants.length > 0 && hasMoneyTracking && (
          <div className="mt-4 pt-4 border-t border-border">
            <h3 className="text-sm font-semibold text-text-primary mb-3">Contributors</h3>
            <div tabIndex={0} role="group" aria-label="Contributors" className="space-y-2 max-h-64 overflow-y-auto">
              {participants.map((p) => (
                <div key={p.member_id} className="flex items-center justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2">
                    <Avatar src={p.avatar_url} name={p.display_name} size="xs" decorative />
                    <span className="text-text-primary break-words">{p.display_name}</span>
                    {p.is_proxy && (
                      <span className="text-xs text-text-secondary bg-surface px-1.5 py-0.5 rounded">
                        Proxy
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-text-secondary text-right">
                      {p.current_target ? (
                        <>
                          Paid <CurrencyAmount amount={p.confirmed_paid_base ?? 0} currency={currency} /> of <CurrencyAmount amount={p.current_target.amount} currency={currency} />
                        </>
                      ) : (
                        'No target'
                      )}
                    </span>
                    <span className={`text-xs font-medium px-2 py-0.5 rounded-full whitespace-nowrap ${
                      p.status === 'paid' ? 'bg-green-100 text-green-800' :
                      p.status === 'partial' ? 'bg-yellow-100 text-yellow-900' :
                      p.status === 'overdue' ? 'bg-red-100 text-red-800' :
                      p.status === 'pending' ? 'bg-blue-100 text-blue-800' :
                      'bg-gray-100 text-gray-700'
                    }`}>
                      {p.status === 'paid' ? '✓ Paid' :
                       p.status === 'partial' ? 'Part paid' :
                       p.status === 'overdue' ? 'Overdue' :
                       p.status === 'pending' ? 'Not yet paid' : 'No target'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}