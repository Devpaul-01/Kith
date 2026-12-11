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

/**
 * What the server says it is doing, and nothing beyond that. Before the reply
 * starts it names the running step; once text arrives it settles into the
 * same "Used N steps" line the saved reply shows.
 */
export function ActivityLine({ turn }: { turn: LocalTurn }) {
  const hasText = Object.values(turn.drafts).some(Boolean);
  const pastDelay = useElapsed(turn.startedAt, AGENT_LIMITS.workingDelayMs);
  const slow = useElapsed(turn.startedAt, AGENT_LIMITS.stillWorkingMs);
  const started = turn.steps.filter((step) => step.status === 'started');
  const current = started[started.length - 1];

  if (hasText) {
    if (!turn.steps.length) return null;
    return <div className="mb-1"><StepList steps={turn.steps} label={`Used ${stepCount(turn.steps.length)}`} /></div>;
  }
  const waiting = turn.steps.length > 0 || turn.status === 'working' || pastDelay;
  const label = current?.label ?? (waiting ? 'Working on it' : null);
  if (!label) return null;
  return (
    <div className="mb-1" data-testid="assistant-activity" role="status">
      <StepList steps={turn.steps} label={label} active />
      {slow && <p className="mt-0.5 text-xs text-text-secondary">Still working. Larger questions can take up to a minute.</p>}
    </div>
  );
}
