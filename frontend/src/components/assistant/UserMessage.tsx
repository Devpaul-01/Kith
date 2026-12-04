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
    <div {...props} ref={ref} className="flex justify-end focus:outline-none" data-testid="assistant-user-message"
      tabIndex={0} aria-describedby={describedBy}>
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-slate-100 px-4 py-2.5 text-[15px] leading-6 text-text-primary sm:max-w-[80%]">
        <span className="sr-only">You: </span>
        {selection ? (
          <p className="break-words">
            <span className="text-text-secondary">Chose </span>
            <span className="font-medium">{selection.title}</span>
            {selection.subtitle && <span className="block text-sm text-text-secondary">{selection.subtitle}</span>}
          </p>
        ) : (
          <p className="whitespace-pre-wrap break-words">{text}</p>
        )}
      </div>
    </div>
  );
});
