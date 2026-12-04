import { useEffect, useState } from 'react';
import { AGENT_LIMITS } from '@/constants/agent';
import type { LocalTurn } from '@/types/agent';
import { StepList, stepCount } from './StepList';

function useElapsed(since: number, ms: number): boolean {
  const [passed, setPassed] = useState(() => Date.now() - since >= ms);
  useEffect(() => {
    const wait = ms - (Date.now() - since);
    setPassed(wait <= 0);
    if (wait <= 0) return;
    const timer = setTimeout(() => setPassed(true), wait);
    return () => clearTimeout(timer);
  }, [since, ms]);
  return passed;
}

/** What the server says it is doing; nothing is implied beyond that. */
export function ActivityLine({ turn }: { turn: LocalTurn }) {
  const hasText = Object.values(turn.drafts).some(Boolean);
  const pastDelay = useElapsed(turn.startedAt, AGENT_LIMITS.workingDelayMs);
  const slow = useElapsed(turn.startedAt, AGENT_LIMITS.stillWorkingMs);
  const started = turn.steps.filter((step) => step.status === 'started');
  const current = started[started.length - 1] ?? turn.steps[turn.steps.length - 1];
  const waiting = !current && !hasText && (turn.status === 'working' || pastDelay);
  const label = current?.label ?? (waiting ? 'Working on it' : null);
  if (!label && !slow) return null;
  return (
    <div className="space-y-1" data-testid="assistant-activity">
      {label && (
        <div className="flex items-center gap-2 text-sm text-text-secondary">
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent motion-safe:animate-activity" />
          <span>{label}</span>
        </div>
      )}
      {turn.steps.length > 1 && <StepList steps={turn.steps} summary={stepCount(turn.steps.length)} />}
      {slow && <p className="text-xs text-text-secondary">Still working. Larger questions can take up to a minute.</p>}
    </div>
  );
}
