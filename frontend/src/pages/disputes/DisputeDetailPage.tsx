import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Flag, Lock } from 'lucide-react';
import { disputeService } from '@/services/dispute.service';
import { KEYS } from '@/constants/queryKeys';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Spinner } from '@/components/ui/Spinner';
import { Textarea } from '@/components/ui/Textarea';
import { timeAgo } from '@/utils/date';
import { formatCurrency } from '@/utils/currency';
import { parseApiError, userMessage } from '@/utils/errors';
import { outcomeDisplay } from '@/utils/dispute';
import { invalidateAfterDisputeChange } from '@/utils/invalidateMoney';
import showToast from '@/lib/toast';
import type { DisputeEntry, DisputeOutcome } from '@/types/models';
import { Avatar } from '@/components/ui/Avatar';

const MIN_RESOLUTION = 10;

const OUTCOME_EXPLANATION: Record<DisputeOutcome, string> = {
  payment_valid: 'The payment stands and still counts toward the target.',
  payment_invalid: 'The payment was reversed and no longer counts.',
};

export default function DisputeDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { workspaceId } = useWorkspace();
  // Drafts belong to one dispute in one workspace; never carry them across.
  return <DisputeDetail key={`${workspaceId}:${id}`} workspaceId={workspaceId} disputeId={id} />;
}

function PaymentCard({ entry }: { entry: DisputeEntry }) {
  const { workspace } = useWorkspace();
  const baseCurrency = workspace?.base_currency;
  const showEquivalent = !!baseCurrency && baseCurrency !== entry.original_currency;
  return (
    <Card className="space-y-1">
      <p className="text-xs text-text-secondary">Payment in question</p>
      <p className="text-lg font-bold text-text-primary">
        <span>{formatCurrency(Number(entry.original_amount), entry.original_currency)}</span>
        {showEquivalent && (
          <span className="ml-2 text-sm font-normal text-text-secondary">≈ {formatCurrency(Number(entry.base_amount), baseCurrency!)}</span>
        )}
      </p>
      <p className="text-sm text-text-secondary">
        {entry.contributor_name ? (
          <>From <Avatar src={entry.contributor_avatar_url} name={entry.contributor_name} size="xs" decorative className="align-middle mr-1" />{entry.contributor_name} · </>
        ) : ''}recorded {timeAgo(entry.recorded_at)}
      </p>
      <p className="text-sm">
        {entry.container_name ? <span className="text-text-secondary">{entry.container_name} · </span> : null}
        {/* Payment proofs live on the ledger entry. */}
        <Link to={`/app/containers/${entry.container_id}/ledger`} className="text-primary font-medium hover:underline">View in ledger</Link>
      </p>
    </Card>
  );
}

function DisputeDetail({ workspaceId, disputeId }: { workspaceId: string; disputeId: string }) {
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [resolution, setResolution] = useState('');
  const [showResolve, setShowResolve] = useState(false);
  const [outcome, setOutcome] = useState<DisputeOutcome | ''>('');

  const detailKey = KEYS.dispute(workspaceId, disputeId);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: detailKey,
    queryFn: () => disputeService.get(workspaceId, disputeId),
    enabled: !!workspaceId && !!disputeId,
  });
  const dispute = data?.dispute;
  const entry = data?.entry;

  const addNote = useMutation({
    mutationFn: (text: string) => disputeService.addNote(workspaceId, disputeId, { note: text }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: KEYS.disputes(workspaceId) });
      qc.invalidateQueries({ queryKey: detailKey });
      setNote('');
      showToast.success('Note added');
    },
    onError: (e) => {
      // Usually someone else resolved it meanwhile: show the current state.
      qc.invalidateQueries({ queryKey: detailKey });
      showToast.error(userMessage(e, 'Could not add the note. Please try again.'));
    },
  });

  const resolve = useMutation({
    mutationFn: (payload: { resolution_note: string; outcome: DisputeOutcome }) =>
      disputeService.resolve(workspaceId, disputeId, payload),
    onSuccess: (_result, payload) => {
      invalidateAfterDisputeChange(qc, workspaceId, entry?.container_id);
      setShowResolve(false);
      showToast.success(payload.outcome === 'payment_invalid' ? 'Dispute resolved. The payment was reversed.' : 'Dispute resolved. The payment stands.');
    },
    onError: (e) => {
      qc.invalidateQueries({ queryKey: detailKey });
      showToast.error(userMessage(e, 'Could not resolve the dispute. Please try again.'));
    },
  });

  if (isLoading) return <div className="flex justify-center py-16"><Spinner size="lg" /></div>;

  const status = error ? parseApiError(error).status : null;
  // Access can be withdrawn while the page is open, so these win over cached data.
  if (status === 404) {
    return <EmptyState icon={<Flag size={36} />} title="Dispute not found" description="It may belong to a different workspace." />;
  }
  if (status === 403) {
    return <EmptyState icon={<Lock size={36} />} title="You don't have access to this dispute" description="Only the person who raised it and workspace admins can see it." />;
  }
  if (!dispute) {
    return <ErrorState message={userMessage(error, 'Could not load this dispute. Please try again.')} onRetry={() => refetch()} />;
  }

  const decided = outcomeDisplay(dispute);
  const trimmedNote = note.trim();
  const trimmedResolution = resolution.trim();

  return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto space-y-5">
      <div className="flex items-start justify-between gap-3">
        <h1 className="text-xl font-bold text-text-primary">Dispute</h1>
        <Badge status={dispute.status} />
      </div>

      {error && (
        <p className="text-sm text-danger" role="status">
          Could not refresh. What you see may be out of date.{' '}
          <button type="button" className="underline font-medium" onClick={() => refetch()}>Try again</button>
        </p>
      )}

      {entry && <PaymentCard entry={entry} />}

      <Card className="space-y-3">
        <div>
          <p className="text-xs text-text-secondary">Raised by</p>
          <p className="flex items-center gap-2 font-medium text-text-primary mt-0.5">
            <Avatar src={dispute.raised_by_avatar_url} name={dispute.raised_by_name} size="sm" decorative />
            {dispute.raised_by_name ?? 'A former member'}
          </p>
        </div>
        <div>
          <p className="text-xs text-text-secondary">Reason</p>
          <p className="text-sm text-text-primary whitespace-pre-wrap break-words">{dispute.reason}</p>
        </div>
        <p className="text-sm text-text-secondary">Filed {timeAgo(dispute.raised_at)}</p>
      </Card>

      {decided && (
        <Card className="space-y-2">
          <p className="text-xs text-text-secondary">Decision</p>
          <Badge status={dispute.status} label={decided.label} className={decided.className} />
          <p className="text-sm text-text-primary">
            {dispute.outcome ? OUTCOME_EXPLANATION[dispute.outcome] : 'This dispute was resolved before outcomes were recorded.'}
          </p>
          {dispute.resolution_note && (
            <p className="text-sm text-text-primary bg-slate-50 rounded-xl p-3 whitespace-pre-wrap break-words">{dispute.resolution_note}</p>
          )}
          <p className="text-xs text-text-secondary">
            Resolved by {dispute.resolved_by_name && <Avatar src={dispute.resolved_by_avatar_url} name={dispute.resolved_by_name} size="xs" decorative className="align-middle mr-1" />}{dispute.resolved_by_name ?? 'an admin'}
            {dispute.resolved_at ? ` · ${timeAgo(dispute.resolved_at)}` : ''}
          </p>
        </Card>
      )}

      {!!dispute.notes?.length && (
        <Card>
          <h2 id="dispute-notes-heading" className="font-semibold text-text-primary mb-3 text-sm">Notes</h2>
          <ul aria-labelledby="dispute-notes-heading" className="space-y-3">
            {dispute.notes.map((n) => (
              <li key={n.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
                <div className="flex justify-between gap-3 text-xs text-text-secondary mb-1">
                  <span className="inline-flex items-center gap-2 font-medium">
                    <Avatar src={n.avatar_url} name={n.member_name} size="xs" decorative />
                    {n.member_name}
                  </span>
                  <span className="shrink-0">{timeAgo(n.created_at)}</span>
                </div>
                <p className="text-sm text-text-primary whitespace-pre-wrap break-words">{n.note}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {dispute.status === 'open' && (
        <Card className="space-y-3">
          <Textarea label="Add note" placeholder="Add context..." rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex gap-3">
            <Button variant="secondary" fullWidth onClick={() => addNote.mutate(trimmedNote)} disabled={!trimmedNote} loading={addNote.isPending}>
              Add Note
            </Button>
            {isAdmin && (
              <Button variant="danger" fullWidth aria-expanded={showResolve} onClick={() => setShowResolve((s) => !s)}>Resolve</Button>
            )}
          </div>

          {showResolve && isAdmin && (
            <div className="space-y-3 pt-2 border-t border-border">
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-text-primary">What is the outcome?</legend>
                <label className="flex items-start gap-2 text-sm text-text-primary cursor-pointer">
                  <input type="radio" name="outcome" className="mt-1" checked={outcome === 'payment_valid'} onChange={() => setOutcome('payment_valid')} />
                  <span><strong>The payment is valid.</strong> It stays on the ledger and counts toward the target.</span>
                </label>
                <label className="flex items-start gap-2 text-sm text-text-primary cursor-pointer">
                  <input type="radio" name="outcome" className="mt-1" checked={outcome === 'payment_invalid'} onChange={() => setOutcome('payment_invalid')} />
                  <span><strong>The payment is not valid.</strong> It is reversed and no longer counts.</span>
                </label>
              </fieldset>
              <Textarea
                label="Resolution note" placeholder="How was this resolved?" rows={3} maxLength={1000}
                hint={`At least ${MIN_RESOLUTION} characters. The person who raised it will see this.`}
                value={resolution} onChange={(e) => setResolution(e.target.value)}
              />
              <Button
                fullWidth
                onClick={() => outcome && resolve.mutate({ resolution_note: trimmedResolution, outcome })}
                disabled={!outcome || trimmedResolution.length < MIN_RESOLUTION}
                loading={resolve.isPending}
              >
                Confirm resolution
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
