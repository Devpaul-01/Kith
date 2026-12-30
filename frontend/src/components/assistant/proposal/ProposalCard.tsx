import { format } from 'date-fns';
import { AlertCircle, AlertTriangle, ArrowRight, Check, Clock, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { Spinner } from '@/components/ui/Spinner';
import { useCountdown } from '@/hooks/useCountdown';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { useProposal } from '@/hooks/useProposal';
import { useWorkspace } from '@/hooks/useWorkspace';
import { resourceLink } from '@/lib/resourceLink';
import type { Proposal, ProposalStatus, ProposalStatusName } from '@/types/agent';
import { cn } from '@/utils/cn';
import { NextSteps } from './NextSteps';
import { ProposalChanges } from './ProposalChanges';
import { ProposalOutcome } from './ProposalOutcome';
import { OneTimeLink } from './OneTimeLink';
import { TypedConfirmation } from './TypedConfirmation';

const TIERS = {
  2: { label: 'Needs your approval', tone: 'text-primary', icon: ShieldCheck, badge: 'bg-primary-light text-primary' },
  3: { label: 'Admin action', tone: 'text-amber-700', icon: ShieldAlert, badge: 'bg-amber-50 text-amber-600' },
  4: { label: 'Sensitive action', tone: 'text-red-700', icon: AlertTriangle, badge: 'bg-red-50 text-red-600' },
} as const;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

function StatusIcon({ status, tier }: { status: ProposalStatusName | null; tier: 2 | 3 | 4 }) {
  const box = 'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg';
  if (status === 'pending' || status === 'awaiting_confirmation') {
    const { icon: Icon, badge } = TIERS[tier];
    return <span className={cn(box, badge)}><Icon size={16} aria-hidden="true" /></span>;
  }
  if (status === 'executed') return <span className={cn(box, 'bg-green-50 text-green-600')}><Check size={16} strokeWidth={2.5} aria-hidden="true" /></span>;
  if (status === 'rejected') return <span className={cn(box, 'bg-slate-100 text-text-secondary')}><X size={16} aria-hidden="true" /></span>;
  if (status === 'expired') return <span className={cn(box, 'bg-slate-100 text-text-secondary')}><Clock size={16} aria-hidden="true" /></span>;
  if (status === 'failed' || status === 'indeterminate') return <span className={cn(box, 'bg-red-50 text-red-600')}><AlertCircle size={16} aria-hidden="true" /></span>;
  return <span className={cn(box, 'bg-slate-100 text-text-secondary')}><Spinner size="sm" /></span>;
}

/**
 * The one place the assistant can change anything: nothing happens until the
 * member decides. A pending card shows what would change and keeps its two
 * buttons in reach; once decided it shrinks to a single line of outcome.
 */
export function ProposalCard({ proposal, saved }: { proposal: Proposal; saved?: ProposalStatus | null }) {
  const { workspaceId } = useWorkspace();
  const isAdmin = useIsAdmin();
  const card = useProposal(workspaceId, proposal, saved);
  const expiresAt = Date.parse(proposal.expires_at);
  const left = useCountdown(expiresAt);
  const open = card.status === 'pending' || card.status === 'awaiting_confirmation';
  const status = open && left === 0 && Date.now() >= expiresAt ? 'expired' : card.status;
  const actionable = status === 'pending' || status === 'awaiting_confirmation';
  const tier = TIERS[proposal.tier];
  const link = status === 'executed' ? resourceLink(proposal, card.result, isAdmin) : null;
  const soon = actionable && left > 0 && left <= 120;
  const touch = 'min-h-[44px] lg:min-h-[36px]';

  // Announced once at a minute left and once at expiry, not every second.
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (actionable && left === 60) setAnnouncement('This card expires in one minute.');
    if (status === 'expired' && card.status !== 'expired') setAnnouncement('This card has expired.');
  }, [left, status]);

  const expiry = actionable && (
    <span className={cn('inline-flex items-center gap-1 text-xs tabular-nums', soon ? 'font-medium text-amber-700' : 'text-text-secondary')}>
      <Clock size={12} aria-hidden="true" />
      {soon ? `Expires in ${clock(left)}` : `Expires ${format(expiresAt, 'HH:mm')}`}
    </span>
  );

  return (
    <section data-testid="assistant-proposal" data-status={status ?? 'loading'} aria-label={proposal.summary}
      className={cn('mt-3 min-w-0 overflow-hidden rounded-xl border bg-surface-card shadow-[0_1px_2px_rgb(15_23_42/0.04)]',
        actionable ? 'border-slate-300/80' : 'border-border')}>
      <div className="flex items-start gap-3 px-3.5 pt-3 sm:px-4">
        <StatusIcon status={status ?? null} tier={proposal.tier} />
        <div className="min-w-0 flex-1">
          {actionable && <p className={cn('text-xs font-semibold leading-4', tier.tone)}>{tier.label}</p>}
          <h3 className={cn('break-words text-sm font-semibold leading-5 text-text-primary', !actionable && 'pt-1.5')}>{proposal.summary}</h3>
        </div>
      </div>
      {/* On phones the details use the card's full width; from sm they line up under the title. */}
      <div className="px-3.5 pb-3 pt-1.5 sm:pl-[60px] sm:pr-4">
        <ProposalChanges proposal={proposal} decided={!actionable && status !== null} />
      </div>

      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-3.5 py-2.5 sm:px-4',
        actionable ? 'bg-slate-50/70' : 'bg-transparent')}>
        {card.loading && <Skeleton className="h-8 w-40" />}
        {card.loadFailed && (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-text-secondary">The card's status couldn't be read.</p>
            <Button size="sm" variant="secondary" onClick={card.reload}>Try again</Button>
          </div>
        )}
        {actionable && !card.locked && card.notice && <p role="alert" className="w-full text-[13px] text-danger">{card.notice}</p>}
        {actionable && !card.locked && status === 'pending' && (
          <>
            {expiry}
            <div className="ml-auto grid w-full grid-cols-2 gap-2 min-[400px]:flex min-[400px]:w-auto">
              <Button size="sm" variant="secondary" className={touch} onClick={() => void card.reject()}
                loading={card.pending === 'reject'} disabled={card.pending !== null}>Reject</Button>
              <Button size="sm" className={touch} onClick={() => void card.approve()}
                loading={card.pending === 'approve'} disabled={card.pending !== null}>
                {proposal.tier === 4 ? 'Approve, then confirm' : 'Approve'}
              </Button>
            </div>
          </>
        )}
        {actionable && !card.locked && status === 'awaiting_confirmation' && (
          <>
            <div className="w-full">{expiry}</div>
            <TypedConfirmation tool={proposal.tool} pending={card.pending === 'confirm'} disabled={card.pending !== null}
              onConfirm={() => void card.confirm()} onReject={() => void card.reject()} />
          </>
        )}
        {actionable && card.locked && <p role="alert" className="text-[13px] text-text-secondary">{card.notice}</p>}
        {status && !actionable && (
          <ProposalOutcome proposal={proposal} status={status} result={card.result} notice={card.notice}
            pending={card.pending === 'approve'} onFinish={() => void card.approve()} />
        )}
        {link && (
          <Link to={link.to} className="inline-flex min-h-[44px] items-center gap-1 rounded text-[13px] font-medium text-primary underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 lg:min-h-[32px]">
            {link.label}<ArrowRight size={14} aria-hidden="true" />
          </Link>
        )}
        {status === 'executed' && <NextSteps proposal={proposal} />}
        {card.oneTime && (
          <OneTimeLink url={card.oneTime.public_url ?? card.oneTime.invite_url ?? ''} expiresAt={card.oneTime.expires_at}
            kind={card.oneTime.public_url ? 'public' : 'invite'} onDismiss={card.dismissOneTime} />
        )}
        <span aria-live="polite" className="sr-only">{announcement}</span>
      </div>
    </section>
  );
}
