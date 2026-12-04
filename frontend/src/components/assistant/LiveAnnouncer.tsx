import { useEffect, useRef, useState } from 'react';
import { describeTurnProblem } from '@/constants/agent';
import { useAgentTurnStore } from '@/store/agentTurnStore';

const STEP_GAP = 2000;

/** One polite voice for the reply, so streamed text is not read out token by token. */
export function LiveAnnouncer({ conversationKey }: { conversationKey: string }) {
  const [message, setMessage] = useState('');
  const lastStep = useRef(0);
  useEffect(() => useAgentTurnStore.subscribe((state, previous) => {
    const live = state.live;
    if (live?.status === 'working' && previous.live?.status !== 'working') setMessage('Assistant is replying');
    const step = live?.steps[live.steps.length - 1];
    if (step?.status === 'started' && step.id !== previous.live?.steps[previous.live.steps.length - 1]?.id
        && Date.now() - lastStep.current >= STEP_GAP) {
      lastStep.current = Date.now();
      setMessage(step.label);
    }
    if (state.settled && state.settled !== previous.settled) {
      setMessage(`Reply ready. ${state.settled.replyPreview.slice(0, 200)}`);
    }
    const problem = state.problems[conversationKey];
    if (problem && problem !== previous.problems[conversationKey]) setMessage(describeTurnProblem(problem).message);
  }), [conversationKey]);
  return <p aria-live="polite" className="sr-only" data-testid="assistant-announcer">{message}</p>;
}
