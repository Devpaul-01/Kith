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
      <div role="radiogroup" aria-label="Choose the one you mean" className="space-y-2">
        {request.candidates.map((candidate, index) => (
          <button key={index} ref={(node) => { options.current[index] = node; }} type="button" role="radio"
            aria-checked={false} aria-disabled={!active} tabIndex={active && index === focused ? 0 : -1}
            onKeyDown={(event) => move(event, index)} onFocus={() => setFocused(index)}
            onClick={() => { if (active) onChoose(candidate); }}
            className={cn(
              'block min-h-[44px] w-full rounded-xl border border-border bg-surface-card px-4 py-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
              active ? 'hover:border-primary hover:bg-primary-light/30' : 'cursor-default opacity-60',
            )}>
            <span className="block break-words text-sm font-medium text-text-primary">{candidate.title}</span>
            {candidate.subtitle && <span className="block break-words text-sm text-text-secondary">{candidate.subtitle}</span>}
          </button>
        ))}
      </div>
      {request.has_more && (
        <p className="mt-2 text-xs text-text-secondary">More matches exist. Add details in your message to narrow them down.</p>
      )}
    </div>
  );
}
