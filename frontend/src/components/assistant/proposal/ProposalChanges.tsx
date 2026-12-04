import { ArrowRight } from 'lucide-react';
import { CurrencyAmount } from '@/components/ui/CurrencyAmount';
import type { Proposal } from '@/types/agent';
import { cn } from '@/utils/cn';
import { presentProposal, type CardValue } from './presenters';

const same = (a: CardValue, b: CardValue) => JSON.stringify(a) === JSON.stringify(b);

function Value({ value, className }: { value: CardValue; className?: string }) {
  return value.kind === 'money'
    ? <CurrencyAmount amount={value.amount} currency={value.currency} className={cn('tabular-nums', className)} />
    : <span className={cn('whitespace-pre-wrap break-words tabular-nums', className)}>{value.text}</span>;
}

export function ProposalChanges({ proposal }: { proposal: Proposal }) {
  const { caption, rows } = presentProposal(proposal);
  return (
    <div>
      {caption && <p className="mb-2 break-words text-sm text-text-secondary">{caption}</p>}
      <dl className="space-y-2 sm:space-y-1.5">
        {rows.map((row) => (
          <div key={row.label} className="text-sm sm:grid sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)] sm:gap-3">
            <dt className="text-text-secondary">{row.label}</dt>
            <dd className="flex flex-wrap items-baseline gap-x-2 text-text-primary">
              {row.before && !same(row.before, row.after) && (
                <>
                  <span className="sr-only">from</span>
                  <Value value={row.before} className="text-text-secondary line-through" />
                  <ArrowRight size={12} aria-hidden="true" className="self-center text-text-secondary" />
                  <span className="sr-only">to</span>
                </>
              )}
              <Value value={row.after} className="font-medium" />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
