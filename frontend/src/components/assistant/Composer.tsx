import { ArrowUp, Mic, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { AGENT_LIMITS, allowanceMessage, formatResetTime, formatWait } from '@/constants/agent';
import { useAgentUsage } from '@/hooks/useAgentUsage';
import { useCountdown } from '@/hooks/useCountdown';
import { MAX_RECORDING_SECONDS, useVoiceInput, voiceSupported } from '@/hooks/useVoiceInput';
import { conversationKey, useAgentTurnStore } from '@/store/agentTurnStore';
import { cn } from '@/utils/cn';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const MAX_LINES = 8;
const USAGE_WARN_PCT = 80;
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
  const usage = useAgentUsage(workspaceId);
  const voice = useVoiceInput(workspaceId, key);
  // A full conversation has no composer, so the microphone must not stay on behind it.
  useEffect(() => { if (full) voice.cancel(); }, [full]);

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
    reason = (cooldown && allowanceMessage(cooldown.code, wait))
      || `You're sending messages quickly. Try again in ${formatWait(wait)}.`;
  } else if (usage.data?.available) {
    const { you, workspace, resets_at } = usage.data;
    // Warn before the limit, in the viewer's own terms: their share first, then the workspace.
    if (you.used_pct >= USAGE_WARN_PCT) {
      reason = `You've used ${you.used_pct}% of your share of today's assistant allowance. It resets ${formatResetTime(resets_at)}.`;
    } else if (workspace.used_pct >= USAGE_WARN_PCT) {
      reason = `Your workspace has used ${workspace.used_pct}% of today's assistant allowance. It resets ${formatResetTime(resets_at)}.`;
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-[max(env(safe-area-inset-bottom),0.5rem)] pt-2 sm:px-6">
      {reason && <p className="mb-1.5 px-2 text-xs leading-5 text-text-secondary" data-testid="assistant-composer-reason">{reason}</p>}
      <form onSubmit={(event) => { event.preventDefault(); send(); }}
        className="flex items-end gap-2 rounded-[20px] border border-slate-300/70 bg-surface-card p-1.5 pl-2 shadow-[0_1px_2px_rgb(15_23_42/0.04),0_6px_20px_-10px_rgb(15_23_42/0.16)] transition-[border-color,box-shadow] focus-within:border-primary/50 focus-within:shadow-[0_0_0_4px_rgb(37_99_235/0.10),0_6px_20px_-10px_rgb(15_23_42/0.16)]">
        <textarea ref={field} id="assistant-composer" rows={1} value={draft} aria-label="Message the assistant"
          placeholder="Ask about your workspace" data-testid="assistant-input"
          onChange={(event) => useAgentTurnStore.getState().setDraft(key, event.target.value)} onKeyDown={onKeyDown}
          className="max-h-[220px] min-h-[44px] min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-2.5 text-base leading-6 text-text-primary placeholder:text-slate-500 focus:outline-none lg:min-h-[40px] lg:py-2 lg:text-[15px] lg:leading-6" />
        {voice.state === 'recording' && (
          <button type="button" aria-label="Discard recording" onClick={voice.cancel}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-[14px] text-text-secondary hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 lg:h-10 lg:w-10">
            <X size={18} aria-hidden="true" />
          </button>
        )}
        {voiceSupported() && (
          <button type="button" data-testid="assistant-voice"
            aria-label={voice.state === 'recording' ? 'Stop recording and transcribe' : 'Record a message'}
            disabled={voice.state === 'starting' || voice.state === 'transcribing'}
            onClick={() => (voice.state === 'recording' ? voice.stop() : void voice.start())}
            className={cn('flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-[14px] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 lg:h-10 lg:w-10 disabled:cursor-wait disabled:opacity-50',
              voice.state === 'recording' ? 'bg-red-600 text-white hover:bg-red-700' : 'text-text-secondary hover:bg-slate-100')}>
            {voice.state === 'recording' ? <Square size={14} fill="currentColor" aria-hidden="true" /> : <Mic size={18} aria-hidden="true" />}
          </button>
        )}
        {liveHere ? (
          <button type="button" aria-label="Stop reply" onClick={() => useAgentTurnStore.getState().stop()}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-[14px] bg-primary text-white transition-colors hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 lg:h-10 lg:w-10">
            <Square size={14} fill="currentColor" aria-hidden="true" />
          </button>
        ) : (
          <button type="submit" aria-label="Send message" disabled={!sendable}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-[14px] bg-primary text-white transition-colors hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 lg:h-10 lg:w-10 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400">
            <ArrowUp size={18} aria-hidden="true" />
          </button>
        )}
      </form>
      {voice.state !== 'idle' && voice.state !== 'starting' && (
        <p role="status" className="px-2 pt-1 text-xs tabular-nums text-text-secondary">
          {voice.state === 'recording'
            ? `Recording ${clock(voice.seconds)} of ${clock(MAX_RECORDING_SECONDS)}. Tap stop to transcribe.`
            : 'Transcribing…'}
        </p>
      )}
      <div className="flex items-center justify-between gap-3 px-2 pt-1 text-xs text-text-secondary empty:hidden sm:min-h-[20px]">
        <p className="hidden truncate sm:[@media(pointer:fine)]:block">
          {liveHere ? 'Esc stops the reply' : 'Enter to send, Shift + Enter for a new line'}
        </p>
        {draft.length >= AGENT_LIMITS.counterFrom && (
          <p className={cn('ml-auto tabular-nums', tooLong && 'font-medium text-danger')} data-testid="assistant-counter">
            {length.toLocaleString('en-US')} / {AGENT_LIMITS.messageChars.toLocaleString('en-US')}
          </p>
        )}
      </div>
    </div>
  );
}
