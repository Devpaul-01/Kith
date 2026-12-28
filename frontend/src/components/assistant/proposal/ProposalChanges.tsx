import { ArrowRight, ChevronDown } from 'lucide-react';
import { useId, useState } from 'react';
import { CurrencyAmount } from '@/components/ui/CurrencyAmount';
import type { Proposal } from '@/types/agent';
import { cn } from '@/utils/cn';
import { presentProposal, summaryRows, type CardRow, type CardValue } from './presenters';

const same = (a: CardValue, b: CardValue) => JSON.stringify(a) === JSON.stringify(b);

function Value({ value, className, clamp }: { value: CardValue; className?: string; clamp?: boolean }) {
  return value.kind === 'money'
    ? <CurrencyAmount amount={value.amount} currency={value.currency} className={cn('tabular-nums', className)} />
    : <span className={cn('min-w-0 whitespace-pre-wrap break-words tabular-nums [overflow-wrap:anywhere]', clamp && 'line-clamp-2', className)}>{value.text}</span>;
}

function Row({ row, clamp }: { row: CardRow; clamp: boolean }) {
  const changed = row.before && !same(row.before, row.after);
  return (
    <div className="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] gap-x-3 text-[13px] leading-5 sm:grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)]">
      <dt className="break-words text-text-secondary">{row.label}</dt>
      <dd className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-text-primary">
        {changed && (
          <>
            <span className="sr-only">from</span>
            <Value value={row.before!} className="text-text-secondary line-through decoration-slate-400" />
            <ArrowRight size={12} aria-hidden="true" className="flex-shrink-0 self-center text-text-secondary" />
            <span className="sr-only">to</span>
          </>
        )}
        <Value value={row.after} className="font-medium" clamp={clamp} />
      </dd>
    </div>
  );
}

/**
 * The fields a card would change. A pending card shows the few that matter
 * most; a decided card keeps them behind "Show details" so the conversation
 * history stays short.
 */
export function ProposalChanges({ proposal, decided = false }: { proposal: Proposal; decided?: boolean }) {
  const { caption, rows } = presentProposal(proposal);
  const [open, setOpen] = useState(false);
  const id = useId();
  // Money confirmed in bulk: every payment must be readable before approving.
  const summary = proposal.tool === 'confirm_pending_payments'
    ? { shown: rows, more: 0, clamped: false } : summaryRows(rows);
  const visible = open ? rows : decided ? [] : summary.shown;
  const hidden = decided ? rows.length : summary.more;
  const toggle = rows.length > 0 && (decided || summary.more > 0 || summary.clamped);
  const label = open
    ? (decided ? 'Hide details' : 'Show fewer details')
    : decided ? 'Show details' : hidden > 0 ? `Show ${hidden} more detail${hidden === 1 ? '' : 's'}` : 'Show full details';

  return (
    <div className="min-w-0">
      {caption && <p className="break-words text-[13px] leading-5 text-text-secondary">{caption}</p>}
      {visible.length > 0 && (
        <dl id={id} className={cn('space-y-1.5', caption && 'mt-2.5')}>
          {visible.map((row) => <Row key={row.label} row={row} clamp={!open} />)}
        </dl>
      )}
      {toggle && (
        <button type="button" aria-expanded={open} aria-controls={open || !decided ? id : undefined} onClick={() => setOpen((v) => !v)}
          className={cn('-ml-1 inline-flex min-h-[32px] items-center gap-1 rounded-md px-1 text-[13px] font-medium text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
            (visible.length > 0 || caption) && 'mt-1')}>
          {label}
          <ChevronDown size={14} aria-hidden="true" className={cn('transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
        </button>
      )}
    </div>
  );
}
