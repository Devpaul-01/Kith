import { Check, ChevronRight, X } from 'lucide-react';
import { useId, useState } from 'react';
import type { TurnStep } from '@/types/agent';
import { cn } from '@/utils/cn';

export const stepCount = (n: number) => `${n} step${n === 1 ? '' : 's'}`;

function StepIcon({ status }: { status: TurnStep['status'] }) {
  if (status === 'completed') {
    return <><Check size={12} strokeWidth={2.5} aria-hidden="true" className="text-text-secondary" /><span className="sr-only">Done:</span></>;
  }
  if (status === 'failed') {
    return <><X size={12} strokeWidth={2.5} aria-hidden="true" className="text-danger" data-testid="assistant-step-failed" /><span className="sr-only">Failed:</span></>;
  }
  return (
    <>
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent motion-safe:animate-activity" />
      <span className="sr-only">In progress:</span>
    </>
  );
}

/**
 * What the server reported doing, as one quiet line that opens into the list
 * of steps. The same line is used while a reply is written and after it is
 * saved, so finishing a reply does not move anything.
 */
export function StepList({ steps, label, active = false }: {
  steps: TurnStep[];
  /** The line's text: the running step's label, or a summary such as "Used 2 steps". */
  label: string;
  /** A step is running: the label sweeps and the dot pulses. */
  active?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const failed = steps.filter((step) => step.status === 'failed').length;
  const expandable = steps.length > 1 || (steps.length === 1 && steps[0].label !== label);
  const content = (
    <>
      {active
        ? <span aria-hidden="true" className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-accent motion-safe:animate-activity" />
        : expandable && (
          <ChevronRight size={14} aria-hidden="true"
            className={cn('-ml-0.5 flex-shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
        )}
      <span className={cn('min-w-0 truncate', active && 'assistant-shimmer')}>{label}</span>
      {failed > 0 && !active && <span className="flex-shrink-0 text-danger">{failed} failed</span>}
      {/* A running label changes as the work moves on; the count keeps the toggle's name meaningful. */}
      {expandable && !label.includes(stepCount(steps.length)) && <span className="sr-only">{`(${stepCount(steps.length)})`}</span>}
    </>
  );
  return (
    <div className="min-w-0" data-testid="assistant-steps">
      {expandable ? (
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}
          className="inline-flex min-h-[28px] max-w-full items-center gap-1.5 rounded-md text-[13px] text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
          {content}
        </button>
      ) : (
        <p className="inline-flex min-h-[28px] max-w-full items-center gap-1.5 text-[13px] text-text-secondary">{content}</p>
      )}
      {expandable && (
        <div id={id} className="assistant-disclosure" data-open={open}>
          <div>
            <ol className="mb-1 ml-[3px] mt-1 space-y-1.5 border-l border-border pl-3.5" aria-label="Steps">
              {steps.map((step) => (
                <li key={step.id} className="flex min-w-0 items-center gap-2 text-[13px] text-text-secondary">
                  <span className="flex h-3 w-3 flex-shrink-0 items-center justify-center"><StepIcon status={step.status} /></span>
                  <span className="min-w-0 break-words">{step.label}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
