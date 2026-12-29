import { Check, Copy, Pencil, RotateCw } from 'lucide-react';
import { forwardRef, useEffect, useState } from 'react';
import { copyText } from '@/lib/clipboard';
import type { DisplaySelection } from '@/types/agent';

type Props = {
  text: string; selection?: DisplaySelection; describedBy?: string;
  /** Omit to hide the button. */
  onEdit?: () => void; onRetry?: () => void;
} & React.HTMLAttributes<HTMLDivElement>;

const ACTION = 'inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-slate-200/60 hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9';

function Actions({ text, onEdit, onRetry }: Pick<Props, 'text' | 'onEdit' | 'onRetry'>) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="mt-0.5 flex h-8 items-center gap-1 text-text-secondary opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 group-focus:opacity-100 [@media(pointer:coarse)]:opacity-100">
      <button type="button" className={ACTION} aria-label={copied ? 'Copied' : 'Copy message'}
        onClick={() => void copyText(text, 'Message copied', "The message couldn't be copied").then(setCopied)}>
        {copied ? <Check size={14} aria-hidden="true" className="text-success" /> : <Copy size={14} aria-hidden="true" />}
      </button>
      {onEdit && (
        <button type="button" className={ACTION} aria-label="Edit message" title="Edit and send as a new message" onClick={onEdit}>
          <Pencil size={14} aria-hidden="true" />
        </button>
      )}
      {onRetry && (
        <button type="button" className={ACTION} aria-label="Send again" title="Send again" onClick={onRetry}>
          <RotateCw size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** The user's own words as plain text, or the candidate they chose. */
export const UserMessage = forwardRef<HTMLDivElement, Props>(function UserMessage(
  { text, selection, describedBy, onEdit, onRetry, ...props }, ref,
) {
  return (
    <div {...props} ref={ref} className="group flex flex-col items-end rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      data-testid="assistant-user-message" tabIndex={0} aria-describedby={describedBy}>
      <div className="min-w-0 max-w-[85%] rounded-[18px] rounded-br-md bg-slate-200/70 px-3.5 py-2 text-[15px] leading-6 text-text-primary sm:max-w-[75%] sm:px-4 sm:py-2.5">
        <span className="sr-only">You: </span>
        {selection ? (
          <p className="break-words">
            <span className="text-text-secondary">Chose </span>
            <span className="font-medium">{selection.title}</span>
            {selection.subtitle && <span className="block text-sm text-text-secondary">{selection.subtitle}</span>}
          </p>
        ) : (
          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{text}</p>
        )}
      </div>
      {!selection && (onEdit || onRetry) && <Actions text={text} onEdit={onEdit} onRetry={onRetry} />}
    </div>
  );
});
