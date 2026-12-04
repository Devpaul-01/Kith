import type { LocalTurn } from '@/types/agent';
import { ActivityLine } from './ActivityLine';
import { AssistantMark } from './AssistantMark';
import MarkdownText from './MarkdownText';
import { UserMessage } from './UserMessage';

export const draftText = (turn: LocalTurn) =>
  Object.keys(turn.drafts).map(Number).sort((a, b) => a - b).map((call) => turn.drafts[call]).join('\n\n');

export function LiveTurn({ turn }: { turn: LocalTurn }) {
  const text = draftText(turn);
  const quiet = turn.status === 'sending' && turn.steps.length === 0 && !text;
  return (
    <div className="space-y-2" data-testid="assistant-live-turn">
      <UserMessage text={turn.message} selection={turn.selection} />
      <div className="flex items-start gap-3">
        {/* Hidden, not removed, so the activity line's own delay decides when anything appears. */}
        <div className={quiet ? 'opacity-0' : undefined}><AssistantMark /></div>
        <div className="min-w-0 max-w-[68ch] flex-1 space-y-1 pt-0.5">
          <ActivityLine turn={turn} />
          {text && <MarkdownText text={text} streaming />}
        </div>
      </div>
    </div>
  );
}
