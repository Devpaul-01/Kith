import { Check } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import type { Proposal, ProposalStatusName } from '@/types/agent';
import { outcomeLine } from './presenters';

export function ProposalOutcome({ proposal, status, notice, pending, onFinish }: {
  proposal: Proposal; status: ProposalStatusName; notice: string | null; pending: boolean; onFinish: () => void;
}) {
  const plain = (message: string) => <p className="text-sm text-text-secondary">{message}</p>;
  switch (status) {
    case 'executed':
      return (
        <p className="flex items-center gap-2 text-sm text-text-primary">
          <Check size={16} className="text-success" aria-hidden="true" />
          <span><strong>Done.</strong> {outcomeLine(proposal)}</span>
        </p>
      );
    case 'rejected': return plain('Rejected. Nothing was changed.');
    case 'expired': return plain('Expired. Nothing was changed. Ask again for a new card.');
    case 'failed': return plain(notice ?? "This couldn't be completed. Nothing was changed.");
    case 'approval_pending':
    case 'confirmation_pending':
    case 'rejection_pending':
      return <div className="flex items-center gap-2 text-sm text-text-secondary"><Spinner size="sm" />Finishing</div>;
    case 'audit_pending':
      return (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm text-text-secondary"><Spinner size="sm" />Applied. Finishing the record.</div>
          <Button size="sm" variant="secondary" loading={pending} onClick={onFinish}>Finish</Button>
        </div>
      );
    case 'indeterminate':
      return plain("We couldn't confirm whether this finished. Check the record in Kith before trying again.");
    default: return plain('Outcome no longer available.');
  }
}
