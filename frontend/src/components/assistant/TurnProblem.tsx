import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { describeTurnProblem } from '@/constants/agent';
import { useCountdown } from '@/hooks/useCountdown';
import { conversationKey, useAgentTurnStore } from '@/store/agentTurnStore';
import type { LocalTurn } from '@/types/agent';
import { UserMessage } from './UserMessage';

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return online;
}

export const focusComposer = () => setTimeout(() => document.getElementById('assistant-composer')?.focus(), 0);

/** A turn that did not finish: what happened, and what the member can do. */
export function TurnProblem({ turn, busy, onReload }: { turn: LocalTurn; busy: boolean; onReload: () => void }) {
  const { retry, edit, discard } = useAgentTurnStore.getState();
  const streaming = useAgentTurnStore((s) => s.live !== null);
  const cooldown = useAgentTurnStore((s) => s.cooldown);
  const wait = useCountdown(cooldown?.until);
  const online = useOnline();
  const key = conversationKey(turn.requestedConversationId);
  const { message, action } = describeTurnProblem(turn);

  const saveable = turn.status === 'interrupted';
  const showRetry = action === 'retry' || action === 'reload' || (action === 'edit' && Boolean(turn.selection));
  // Editing is offered only when the message was certainly not saved.
  const showEdit = !turn.selection && !saveable && (action === 'retry' || action === 'edit');
  const showDiscard = turn.recovered || action === 'none' || (action === 'edit' && Boolean(turn.selection));
  const blocked = streaming || busy || wait > 0 || (turn.error?.code === 'NETWORK_ERROR' && !online);

  return (
    <div className="space-y-2" data-testid="assistant-turn-problem">
      <UserMessage text={turn.message} selection={turn.selection} />
      <div className="rounded-xl border border-border bg-surface-card px-4 py-3">
        <p role="status" className="text-sm text-text-primary">{message}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {showRetry && (
            <Button size="sm" disabled={blocked} onClick={() => void retry(key)}>
              {turn.recovered ? 'Resend' : 'Retry'}
            </Button>
          )}
          {showEdit && (
            <Button size="sm" variant="secondary" onClick={() => { edit(key); focusComposer(); }}>Edit message</Button>
          )}
          {action === 'reload' && <Button size="sm" variant="secondary" onClick={onReload}>Reload</Button>}
          {showDiscard && (
            <Button size="sm" variant="ghost" onClick={() => discard(key)}>{turn.recovered ? 'Discard' : 'Dismiss'}</Button>
          )}
        </div>
        {turn.error && (turn.error.requestId || turn.error.code !== 'STREAM_INTERRUPTED') && !turn.recovered && (
          <details className="mt-2 text-xs text-text-secondary">
            <summary className="cursor-pointer">Details</summary>
            <p className="mt-1 break-all">Code: {turn.error.code}</p>
            {turn.error.requestId && <p className="break-all">Reference: {turn.error.requestId}</p>}
          </details>
        )}
      </div>
    </div>
  );
}
