import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isSelectedField } from '@/constants/agent';
import type { SelectionCandidate, SelectionRequest } from '@/types/agent';
import { cn } from '@/utils/cn';

/** Candidates the server offered. Only the newest card can be answered. */
export function SelectionCard({ request, interactive, onChoose }: {
  request: SelectionRequest; interactive: boolean; onChoose: (candidate: SelectionCandidate) => void;
}) {
  const known = isSelectedField(request.selected_field);
  const active = interactive && known;
  const [focused, setFocused] = useState(0);
  const options = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!known) console.warn('Assistant offered an unknown selection field', request.selected_field);
  }, [known, request.selected_field]);

  const move = (event: React.KeyboardEvent, index: number) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step || !active) return;
    event.preventDefault();
    const next = (index + step + request.candidates.length) % request.candidates.length;
    setFocused(next);
    options.current[next]?.focus();
  };

  return (
    <div className="mt-3" data-testid="assistant-selection">
      <div role="radiogroup" aria-label="Choose the one you mean"
        className={cn('divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-card', !active && 'opacity-60')}>
        {request.candidates.map((candidate, index) => (
          <button key={index} ref={(node) => { options.current[index] = node; }} type="button" role="radio"
            aria-checked={false} aria-disabled={!active} tabIndex={active && index === focused ? 0 : -1}
            onKeyDown={(event) => move(event, index)} onFocus={() => setFocused(index)}
            onClick={() => { if (active) onChoose(candidate); }}
            className={cn(
              'group/option flex min-h-[44px] w-full items-center gap-3 px-3.5 py-2.5 text-left focus:outline-none focus-visible:bg-primary-light/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40',
              active ? 'hover:bg-slate-50' : 'cursor-default',
            )}>
            <span aria-hidden="true" className={cn('h-4 w-4 flex-shrink-0 rounded-full border-[1.5px] border-slate-300 transition-colors',
              active && 'group-hover/option:border-primary group-focus-visible/option:border-[5px] group-focus-visible/option:border-primary')} />
            <span className="min-w-0 flex-1">
              <span className="block break-words text-sm font-medium leading-5 text-text-primary">{candidate.title}</span>
              {candidate.subtitle && <span className="block break-words text-[13px] leading-5 text-text-secondary">{candidate.subtitle}</span>}
            </span>
            {active && <ChevronRight size={16} aria-hidden="true" className="flex-shrink-0 text-slate-300 group-hover/option:text-text-secondary" />}
          </button>
        ))}
      </div>
      {request.has_more && (
        <p className="mt-2 text-xs leading-5 text-text-secondary">More matches exist. Add details in your message to narrow them down.</p>
      )}
    </div>
  );
}
