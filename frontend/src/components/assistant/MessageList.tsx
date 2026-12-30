import { format, isToday, isYesterday } from 'date-fns';
import { Fragment, useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { SELECTION_MESSAGE } from '@/constants/agent';
import { useCountdown } from '@/hooks/useCountdown';
import { useStickToBottom } from '@/hooks/useStickToBottom';
import { draftInComposer } from '@/lib/composerDraft';
import { conversationKey, useAgentTurnStore } from '@/store/agentTurnStore';
import type { DisplayMessage, LocalTurn, SelectionCandidate } from '@/types/agent';
import { AssistantMessage } from './AssistantMessage';
import { JumpToLatest } from './JumpToLatest';
import { LiveTurn, draftText } from './LiveTurn';
import { MessageTime } from './MessageTime';
import { unsavedTurn } from './mergeTurn';
import { TurnProblem } from './TurnProblem';
import { UserMessage } from './UserMessage';

export function dayLabel(date: Date): string {
  if (isToday(date)) return 'Today';
  if (isYesterday(date)) return 'Yesterday';
  return format(date, 'd MMM yyyy');
}

function DaySeparator({ date }: { date: Date }) {
  return (
    <div className="flex items-center gap-3 pt-2" role="separator" aria-label={dayLabel(date)}>
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
      <span className="text-xs font-medium text-text-secondary">{dayLabel(date)}</span>
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
    </div>
  );
}

export function MessageList({ workspaceId, conversationId, rows, hasOlder, loadingOlder, onLoadOlder, busy, onReload, full = false }: {
  workspaceId: string; conversationId: string | null; rows: DisplayMessage[];
  hasOlder: boolean; loadingOlder: boolean; onLoadOlder: () => void; busy: boolean; onReload: () => void; full?: boolean;
}) {
  const key = conversationKey(conversationId);
  const live = useAgentTurnStore((s) => (s.live && conversationKey(s.live.requestedConversationId) === key ? s.live : null));
  const streaming = useAgentTurnStore((s) => s.live !== null);
  const problem = useAgentTurnStore((s) => s.problems[key]);
  const stepHistory = useAgentTurnStore((s) => s.stepHistory);
  const wait = useCountdown(useAgentTurnStore((s) => s.cooldown?.until));
  const local: LocalTurn | null = unsavedTurn(rows, live ?? problem);

  // The saved reply arrived (an interrupted turn had in fact committed).
  useEffect(() => {
    if (problem?.turnId && rows.some((row) => row.turn_id === problem.turnId)) useAgentTurnStore.getState().discard(key);
  }, [rows, problem, key]);

  const last = rows[rows.length - 1];
  const { scroller, content, onScroll, showJump, jump, holdPosition } = useStickToBottom({
    firstKey: rows[0]?.id ?? '',
    version: [rows.length, last?.id, local?.clientTurnId, local?.status, local?.steps.length, local ? draftText(local).length : 0].join('|'),
    forceKey: live?.clientTurnId ?? '',
  });

  // A card can be answered only while it is the newest reply and nothing is in flight.
  const answerable = last?.role === 'assistant' && !streaming && !local?.selection ? last.id : null;

  const choose = (message: DisplayMessage) => (candidate: SelectionCandidate) => {
    const request = message.selection_request;
    if (!request) return;
    void useAgentTurnStore.getState().send({
      workspaceId, conversationId, message: SELECTION_MESSAGE,
      selection: {
        field: request.selected_field, payload: candidate.selection,
        title: candidate.title, subtitle: candidate.subtitle,
      },
    });
  };

  // Sending again could make a second card for an action, so turns that made one only offer Edit.
  const madeCard = new Set(rows.filter((row) => row.proposal).map((row) => row.turn_id));
  // The same limits the composer applies.
  const canSend = !streaming && !busy && !full && wait === 0;

  let day = '';
  const separator = (date: Date) => {
    const next = date.toDateString();
    if (next === day) return null;
    day = next;
    return <DaySeparator date={date} />;
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} role="log" aria-label="Conversation" aria-live="off" tabIndex={0}
        className="h-full overflow-y-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
        data-testid="assistant-messages">
        <div ref={content} className="mx-auto w-full max-w-3xl space-y-7 px-4 pb-8 pt-5 sm:px-6">
          {hasOlder && (
            <div className="flex justify-center">
              <Button variant="secondary" size="sm" loading={loadingOlder} onClick={() => { holdPosition(); onLoadOlder(); }}>
                Load earlier messages
              </Button>
            </div>
          )}
          {rows.map((message) => (
            // Keyed by turn, not row id: the optimistic row and the saved row of the
            // same reply are one element, so a card is not torn down and rebuilt
            // (losing focus or a tap) when the saved copy arrives.
            <Fragment key={`${message.turn_id}:${message.role}`}>
              {separator(new Date(message.created_at))}
              {message.role === 'user' ? (
                <MessageTime at={message.created_at}>
                  {(describedBy) => (
                    <UserMessage text={message.text} selection={message.selection} describedBy={describedBy}
                      onEdit={() => draftInComposer(key, message.text)}
                      onRetry={!canSend || madeCard.has(message.turn_id) ? undefined
                        : () => void useAgentTurnStore.getState().send({ workspaceId, conversationId, message: message.text, keepDraft: true })} />
                  )}
                </MessageTime>
              ) : (
                <div className="!mt-3">
                  <AssistantMessage message={message} steps={stepHistory[message.turn_id]}
                    interactive={message.id === answerable} onChoose={choose(message)} />
                </div>
              )}
            </Fragment>
          ))}
          {local && separator(new Date(local.startedAt))}
          {local && (live
            ? <LiveTurn turn={local} />
            : <TurnProblem turn={local} busy={busy} onReload={onReload} />)}
        </div>
      </div>
      {/* Messages fade out under the composer instead of being cut off by a hard edge. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-surface-page to-transparent" />
      <JumpToLatest visible={showJump} streaming={live !== null} onClick={jump} />
    </div>
  );
}
