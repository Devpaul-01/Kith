import { format } from 'date-fns';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { useCountdown } from '@/hooks/useCountdown';
import { useProposal } from '@/hooks/useProposal';
import { useWorkspace } from '@/hooks/useWorkspace';
import type { Proposal, ProposalStatus } from '@/types/agent';
import { cn } from '@/utils/cn';
import { ProposalChanges } from './ProposalChanges';
import { ProposalOutcome } from './ProposalOutcome';
import { OneTimeLink } from './OneTimeLink';
import { TypedConfirmation } from './TypedConfirmation';

const TIERS = {
  2: { rule: 'border-l-primary', line: 'Needs your approval' },
  3: { rule: 'border-l-warning', line: 'Admin action. Needs your approval.' },
  4: { rule: 'border-l-danger', line: 'Sensitive action. Approve, then type confirm.' },
} as const;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** The one place the assistant can change anything: nothing happens until the member decides. */
export function ProposalCard({ proposal, saved }: { proposal: Proposal; saved?: ProposalStatus | null }) {
  const { workspaceId } = useWorkspace();
  const card = useProposal(workspaceId, proposal, saved);
  const expiresAt = Date.parse(proposal.expires_at);
  const left = useCountdown(expiresAt);
  const open = card.status === 'pending' || card.status === 'awaiting_confirmation';
  const status = open && left === 0 && Date.now() >= expiresAt ? 'expired' : card.status;
  const actionable = status === 'pending' || status === 'awaiting_confirmation';
  const tier = TIERS[proposal.tier];
  const soon = actionable && left > 0 && left <= 120;

  // Announced once at a minute left and once at expiry, not every second.
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (actionable && left === 60) setAnnouncement('This card expires in one minute.');
    if (status === 'expired' && card.status !== 'expired') setAnnouncement('This card has expired.');
  }, [left, status]);

  return (
    <section data-testid="assistant-proposal" data-status={status ?? 'loading'} aria-label={proposal.summary}
      className={cn('mt-3 rounded-2xl border border-l-[3px] border-border bg-surface-card', tier.rule)}>
      <div className="px-4 pt-3 pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-text-secondary">
          <span>{tier.line}</span>
          {actionable && (
            <span className="tabular-nums">
              {soon ? `Expires in ${clock(left)}` : `Expires ${format(expiresAt, 'HH:mm')}`}
            </span>
          )}
        </div>
        <p className="mt-1 break-words text-sm font-semibold text-text-primary">{proposal.summary}</p>
      </div>
      <div className="border-t border-border px-4 py-3"><ProposalChanges proposal={proposal} /></div>
      <div className="space-y-2 border-t border-border px-4 py-3">
        {card.loading && <Skeleton className="h-9 w-48" />}
        {card.loadFailed && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-text-secondary">The card's status couldn't be read.</p>
            <Button size="sm" variant="secondary" onClick={card.reload}>Try again</Button>
          </div>
        )}
        {actionable && !card.locked && card.notice && <p role="alert" className="text-sm text-danger">{card.notice}</p>}
        {actionable && !card.locked && status === 'pending' && (
          <div className="flex flex-col-reverse gap-2 min-[380px]:flex-row min-[380px]:justify-end">
            <Button variant="secondary" className="min-h-[44px]" onClick={() => void card.reject()}
              loading={card.pending === 'reject'} disabled={card.pending !== null}>Reject</Button>
            <Button className="min-h-[44px]" onClick={() => void card.approve()}
              loading={card.pending === 'approve'} disabled={card.pending !== null}>
              {proposal.tier === 4 ? 'Approve, then confirm' : 'Approve'}
            </Button>
          </div>
        )}
        {actionable && !card.locked && status === 'awaiting_confirmation' && (
          <TypedConfirmation tool={proposal.tool} pending={card.pending === 'confirm'} disabled={card.pending !== null}
            onConfirm={() => void card.confirm()} onReject={() => void card.reject()} />
        )}
        {actionable && card.locked && <p role="alert" className="text-sm text-text-secondary">{card.notice}</p>}
        {status && !actionable && (
          <ProposalOutcome proposal={proposal} status={status} notice={card.notice}
            pending={card.pending === 'approve'} onFinish={() => void card.approve()} />
        )}
        {card.oneTime && (
          <OneTimeLink url={card.oneTime.invite_url} expiresAt={card.oneTime.expires_at} onDismiss={card.dismissOneTime} />
        )}
        <span aria-live="polite" className="sr-only">{announcement}</span>
      </div>
    </section>
  );
}
