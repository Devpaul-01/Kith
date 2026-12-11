import { AlertCircle, ChevronRight, CircleSlash } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { describeTurnProblem } from '@/constants/agent';
import { useCountdown } from '@/hooks/useCountdown';
import { conversationKey, useAgentTurnStore } from '@/store/agentTurnStore';
import type { LocalTurn } from '@/types/agent';
import { cn } from '@/utils/cn';
import { AssistantRow } from './AssistantMark';
import { draftText } from './LiveTurn';
import MarkdownText from './MarkdownText';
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

  // Whatever had been written before the reply stopped stays on screen, dimmed,
  // so the member can see how far it got.
  const partial = draftText(turn);
  const stopped = turn.status === 'stopped';
  const Icon = stopped ? CircleSlash : AlertCircle;

  return (
    <div className="space-y-3" data-testid="assistant-turn-problem">
      <UserMessage text={turn.message} selection={turn.selection} />
      <AssistantRow>
        {partial && <MarkdownText text={partial} className="mb-2 text-text-secondary [&_*]:text-inherit" />}
        <div className={cn('rounded-xl border px-3.5 py-3', stopped ? 'border-border bg-surface-card' : 'border-amber-200 bg-amber-50/70')}>
          <div className="flex items-start gap-2.5">
            <Icon size={16} aria-hidden="true" className={cn('mt-0.5 flex-shrink-0', stopped ? 'text-text-secondary' : 'text-amber-600')} />
            <div className="min-w-0 flex-1">
              <p role="status" className="break-words text-sm leading-5 text-text-primary">{message}</p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {showRetry && (
                  <Button size="sm" className="min-h-[36px]" disabled={blocked} onClick={() => void retry(key)}>
                    {turn.recovered ? 'Resend' : 'Retry'}
                  </Button>
                )}
                {showEdit && (
                  <Button size="sm" variant="secondary" className="min-h-[36px]" onClick={() => { edit(key); focusComposer(); }}>Edit message</Button>
                )}
                {action === 'reload' && <Button size="sm" variant="secondary" className="min-h-[36px]" onClick={onReload}>Reload</Button>}
                {showDiscard && (
                  <Button size="sm" variant="ghost" className="min-h-[36px]" onClick={() => discard(key)}>{turn.recovered ? 'Discard' : 'Dismiss'}</Button>
                )}
              </div>
              {wait > 0 && <p className="mt-2 text-xs tabular-nums text-text-secondary">You can retry in {wait}s.</p>}
              {turn.error && (turn.error.requestId || turn.error.code !== 'STREAM_INTERRUPTED') && !turn.recovered && (
                <details className="group mt-2 text-xs text-text-secondary">
                  <summary className="inline-flex cursor-pointer select-none list-none items-center gap-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden">
                    <ChevronRight size={12} aria-hidden="true" className="transition-transform group-open:rotate-90 motion-reduce:transition-none" />Details
                  </summary>
                  <p className="mt-1 break-all">Code: {turn.error.code}</p>
                  {turn.error.requestId && <p className="break-all">Reference: {turn.error.requestId}</p>}
                </details>
              )}
            </div>
          </div>
        </div>
      </AssistantRow>
    </div>
  );
}
