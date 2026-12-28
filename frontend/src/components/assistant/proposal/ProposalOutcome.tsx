import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import type { Proposal, ProposalStatusName } from '@/types/agent';
import { outcomeLine } from './presenters';

/** One line saying what became of a decided card. */
export function ProposalOutcome({ proposal, status, result, notice, pending, onFinish }: {
  proposal: Proposal; status: ProposalStatusName; result?: Record<string, unknown>; notice: string | null;
  pending: boolean; onFinish: () => void;
}) {
  const plain = (message: string) => <p className="text-[13px] leading-5 text-text-secondary">{message}</p>;
  switch (status) {
    case 'executed': {
      // A bulk action can finish with some records skipped; never call that "done".
      const done = Number(result?.confirmed_count), asked = Number(result?.requested_count);
      if (done < asked) {
        return <p className="text-[13px] leading-5 text-amber-700"><strong className="font-semibold">Partly done.</strong> {done} of {asked} payments confirmed. Check the rest in Kith.</p>;
      }
      return <p className="text-[13px] leading-5 text-text-primary"><strong className="font-semibold text-green-700">Done.</strong> {outcomeLine(proposal)}</p>;
    }
    case 'rejected': return plain('Rejected. Nothing was changed.');
    case 'expired': return plain('Expired. Nothing was changed. Ask again for a new card.');
    case 'failed': return <p className="text-[13px] leading-5 text-red-700">{notice ?? "This couldn't be completed. Nothing was changed."}</p>;
    case 'approval_pending':
    case 'confirmation_pending':
    case 'rejection_pending':
      return <div className="flex items-center gap-2 text-[13px] text-text-secondary"><Spinner size="sm" />Finishing</div>;
    case 'audit_pending':
      return (
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] text-text-secondary"><Spinner size="sm" />Applied. Finishing the record.</div>
          <Button size="sm" variant="secondary" loading={pending} onClick={onFinish}>Finish</Button>
        </div>
      );
    case 'indeterminate':
      return plain("We couldn't confirm whether this finished. Check the record in Kith before trying again.");
    default: return plain('Outcome no longer available.');
  }
}
