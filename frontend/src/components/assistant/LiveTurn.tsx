import type { LocalTurn } from '@/types/agent';
import { ActivityLine } from './ActivityLine';
import { AssistantRow } from './AssistantMark';
import MarkdownText from './MarkdownText';
import { UserMessage } from './UserMessage';

export const draftText = (turn: LocalTurn) =>
  Object.keys(turn.drafts).map(Number).sort((a, b) => a - b).map((call) => turn.drafts[call]).join('\n\n');

/**
 * The turn being written. It is laid out exactly like a saved user message and
 * reply (same gaps, same type), so swapping it for the saved rows is invisible.
 */
export function LiveTurn({ turn }: { turn: LocalTurn }) {
  const text = draftText(turn);
  const quiet = turn.status === 'sending' && turn.steps.length === 0 && !text;
  return (
    <div className="space-y-3" data-testid="assistant-live-turn">
      <UserMessage text={turn.message} selection={turn.selection} />
      {/* The mark stays hidden until there is something to show, so a fast reply never flickers. */}
      <AssistantRow quiet={quiet}>
        <ActivityLine turn={turn} />
        {text && <MarkdownText text={text} streaming />}
      </AssistantRow>
    </div>
  );
}
