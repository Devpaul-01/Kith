import { Check, Copy } from 'lucide-react';
import { format } from 'date-fns';
import { useEffect, useState } from 'react';
import showToast from '@/lib/toast';
import type { DisplayMessage, SelectionCandidate, TurnStep } from '@/types/agent';
import { AssistantRow } from './AssistantMark';
import MarkdownText from './MarkdownText';
import { MessageTime } from './MessageTime';
import { ProposalCard } from './proposal/ProposalCard';
import { SelectionCard } from './SelectionCard';
import { StepList, stepCount } from './StepList';

export function AssistantMessage({ message, steps, interactive, onChoose }: {
  message: DisplayMessage; steps?: TurnStep[]; interactive: boolean; onChoose: (candidate: SelectionCandidate) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
      showToast.success('Reply copied');
    } catch {
      showToast.error("The reply couldn't be copied");
    }
  };
  return (
    <MessageTime at={message.created_at}>
      {(describedBy) => (
        <AssistantRow className="group rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-4 focus-visible:ring-offset-surface-page"
          tabIndex={0} aria-describedby={describedBy} data-testid="assistant-reply">
          <span className="sr-only">Assistant: </span>
          {steps && steps.length > 0 && <div className="mb-1"><StepList steps={steps} label={`Used ${stepCount(steps.length)}`} /></div>}
          {message.text && <MarkdownText text={message.text} />}
          {message.selection_request && (
            <SelectionCard request={message.selection_request} interactive={interactive} onChoose={onChoose} />
          )}
          {message.proposal && <ProposalCard proposal={message.proposal} saved={message.proposal_status} />}
          {message.text && (
            <div className="-ml-1.5 mt-1 flex h-8 items-center gap-1 text-xs text-text-secondary opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 group-focus:opacity-100 [@media(pointer:coarse)]:opacity-100">
              <button type="button" onClick={() => void copy()} aria-label={copied ? 'Copied' : 'Copy reply'}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-slate-200/60 hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9">
                {copied ? <Check size={14} aria-hidden="true" className="text-success" /> : <Copy size={14} aria-hidden="true" />}
              </button>
              <time dateTime={message.created_at} aria-hidden="true" className="tabular-nums">{format(new Date(message.created_at), 'HH:mm')}</time>
            </div>
          )}
        </AssistantRow>
      )}
    </MessageTime>
  );
}
