import { ArrowUp, Square } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { AGENT_LIMITS, formatWait } from '@/constants/agent';
import { useCountdown } from '@/hooks/useCountdown';
import { conversationKey, useAgentTurnStore } from '@/store/agentTurnStore';
import { cn } from '@/utils/cn';

const MAX_LINES = 8;
const media = (query: string) => window.matchMedia?.(query).matches ?? false;

export function Composer({ workspaceId, conversationId, busy, full, loading, liveTitle, onNewChat }: {
  workspaceId: string; conversationId: string | null; busy: boolean; full: boolean; loading: boolean;
  /** Title of the conversation holding the live turn, when it is not this one. */
  liveTitle?: string; onNewChat: () => void;
}) {
  const key = conversationKey(conversationId);
  const draft = useAgentTurnStore((s) => s.drafts[key] ?? '');
  const live = useAgentTurnStore((s) => s.live);
  const cooldown = useAgentTurnStore((s) => s.cooldown);
  const wait = useCountdown(cooldown?.until);
  const field = useRef<HTMLTextAreaElement>(null);

  const liveHere = live !== null && conversationKey(live.requestedConversationId) === key;
  const liveElsewhere = live !== null && !liveHere;
  const length = draft.trim().length;
  const tooLong = length > AGENT_LIMITS.messageChars;
  const sendable = length > 0 && !tooLong && !live && !busy && !loading && wait === 0;

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    const line = parseFloat(getComputedStyle(el).lineHeight) || 24;
    const limit = line * MAX_LINES + 20;
    el.style.height = `${Math.min(el.scrollHeight, limit)}px`;
    el.style.overflowY = el.scrollHeight > limit ? 'auto' : 'hidden';
  }, [draft]);

  // Focus on arrival and when a reply ends, without pulling focus off a text selection.
  useEffect(() => {
    if (liveHere || media('(pointer: coarse)') || window.getSelection()?.toString()) return;
    field.current?.focus();
  }, [key, liveHere]);

  const send = () => {
    if (!sendable) return;
    void useAgentTurnStore.getState().send({ workspaceId, conversationId, message: draft });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape' && liveHere) { event.preventDefault(); useAgentTurnStore.getState().stop(); return; }
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    // On touch keyboards Enter makes a new line; the button sends.
    if (media('(pointer: coarse)')) return;
    event.preventDefault();
    send();
  };

  if (full) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 pb-[max(env(safe-area-inset-bottom),0.75rem)] sm:px-6" data-testid="assistant-composer-full">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface-card px-4 py-3">
          <p className="text-sm text-text-primary">This conversation is full. Start a new one to continue.</p>
          <Button size="sm" onClick={onNewChat}>New chat</Button>
        </div>
      </div>
    );
  }

  let reason: React.ReactNode = null;
  if (liveElsewhere) {
    reason = (
      <>Finish or stop the reply in{' '}
        <Link className="font-medium text-primary underline underline-offset-2"
          to={live.requestedConversationId ? `/app/assistant/${live.requestedConversationId}` : '/app/assistant'}>
          "{liveTitle ?? 'your other chat'}"
        </Link> first
      </>
    );
  } else if (busy && !liveHere) {
    reason = 'A reply is still being written. This updates automatically.';
  } else if (wait > 0) {
    reason = cooldown?.code === 'AGENT_BUDGET_EXHAUSTED'
      ? `Your workspace has used today's assistant allowance. It resets in ${formatWait(wait)}.`
      : `You're sending messages quickly. Try again in ${formatWait(wait)}.`;
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-1 sm:px-6">
      {reason && <p className="mb-1.5 text-xs text-text-secondary" data-testid="assistant-composer-reason">{reason}</p>}
      <form onSubmit={(event) => { event.preventDefault(); send(); }}
        className="flex items-end gap-2 rounded-2xl border border-border bg-surface-card p-2 shadow-card focus-within:ring-2 focus-within:ring-primary/30">
        <textarea ref={field} id="assistant-composer" rows={1} value={draft} aria-label="Message the assistant"
          placeholder="Ask about your workspace" data-testid="assistant-input"
          onChange={(event) => useAgentTurnStore.getState().setDraft(key, event.target.value)} onKeyDown={onKeyDown}
          className="max-h-[220px] min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-2.5 text-base leading-6 text-text-primary placeholder:text-slate-500 focus:outline-none lg:text-sm lg:leading-6" />
        {liveHere ? (
          <button type="button" aria-label="Stop reply" onClick={() => useAgentTurnStore.getState().stop()}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-primary text-white hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2">
            <Square size={14} fill="currentColor" aria-hidden="true" />
          </button>
        ) : (
          <button type="submit" aria-label="Send message" disabled={!sendable}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-primary text-white hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50">
            <ArrowUp size={18} aria-hidden="true" />
          </button>
        )}
      </form>
      {draft.length >= AGENT_LIMITS.counterFrom && (
        <p className={cn('mt-1 text-right text-xs tabular-nums', tooLong ? 'text-danger' : 'text-text-secondary')} data-testid="assistant-counter">
          {length.toLocaleString('en-US')} / {AGENT_LIMITS.messageChars.toLocaleString('en-US')}
        </p>
      )}
    </div>
  );
}
