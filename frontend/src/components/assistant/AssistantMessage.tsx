import { Copy } from 'lucide-react';
import showToast from '@/lib/toast';
import type { DisplayMessage, SelectionCandidate, TurnStep } from '@/types/agent';
import { AssistantMark } from './AssistantMark';
import MarkdownText from './MarkdownText';
import { MessageTime } from './MessageTime';
import { ProposalCard } from './proposal/ProposalCard';
import { SelectionCard } from './SelectionCard';
import { StepList, stepCount } from './StepList';

export function AssistantMessage({ message, steps, interactive, onChoose }: {
  message: DisplayMessage; steps?: TurnStep[]; interactive: boolean; onChoose: (candidate: SelectionCandidate) => void;
}) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.text);
      showToast.success('Reply copied');
    } catch {
      showToast.error("The reply couldn't be copied");
    }
  };
  return (
    <MessageTime at={message.created_at}>
      {(describedBy) => (
        <div className="group flex items-start gap-3 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          tabIndex={0} aria-describedby={describedBy} data-testid="assistant-reply">
          <AssistantMark />
          <div className="min-w-0 max-w-[68ch] flex-1">
            <span className="sr-only">Assistant: </span>
            {steps && steps.length > 0 && <StepList steps={steps} summary={`Used ${stepCount(steps.length)}`} />}
            {message.text && <MarkdownText text={message.text} />}
            {message.selection_request && (
              <SelectionCard request={message.selection_request} interactive={interactive} onChoose={onChoose} />
            )}
            {message.proposal && <ProposalCard proposal={message.proposal} saved={message.proposal_status} />}
            {message.text && (
              <button type="button" onClick={() => void copy()} aria-label="Copy reply"
                className="mt-1 inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-secondary opacity-0 hover:bg-slate-100 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 group-hover:opacity-100 group-focus-within:opacity-100 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:opacity-100">
                <Copy size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
    </MessageTime>
  );
}
