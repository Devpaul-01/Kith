import { forwardRef } from 'react';
import type { DisplaySelection } from '@/types/agent';

type Props = {
  text: string; selection?: DisplaySelection; describedBy?: string;
} & React.HTMLAttributes<HTMLDivElement>;

/** The user's own words as plain text, or the candidate they chose. */
export const UserMessage = forwardRef<HTMLDivElement, Props>(function UserMessage(
  { text, selection, describedBy, ...props }, ref,
) {
  return (
    <div {...props} ref={ref} className="flex justify-end rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
    </div>
  );
});
