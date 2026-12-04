import { Check, ChevronRight, X } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/Spinner';
import type { TurnStep } from '@/types/agent';
import { cn } from '@/utils/cn';

/** The steps the server reported, behind a disclosure. */
export function StepList({ steps, summary }: { steps: TurnStep[]; summary: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[28px] items-center gap-1 rounded-lg text-xs text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        <ChevronRight size={14} aria-hidden="true" className={cn('transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
        {summary}
      </button>
      {open && (
        <ol className="mt-1 space-y-1 pl-4">
          {steps.map((step) => (
            <li key={step.id} className="flex items-center gap-2 text-xs text-text-secondary">
              {step.status === 'started' && <><Spinner size="sm" className="h-3 w-3 motion-reduce:animate-none" /><span className="sr-only">In progress:</span></>}
              {step.status === 'completed' && <><Check size={12} aria-hidden="true" /><span className="sr-only">Done:</span></>}
              {step.status === 'failed' && <><X size={12} className="text-danger" aria-hidden="true" data-testid="assistant-step-failed" /><span className="sr-only">Failed:</span></>}
              <span>{step.label}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export const stepCount = (n: number) => `${n} step${n === 1 ? '' : 's'}`;
