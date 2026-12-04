import * as Tooltip from '@radix-ui/react-tooltip';
import { format } from 'date-fns';
import { useId, type ReactElement } from 'react';

/** Shows a message's time on hover or focus, and describes it to screen readers. */
export function MessageTime({ at, children }: { at: string; children: (describedBy: string) => ReactElement }) {
  const id = useId();
  const time = format(new Date(at), 'HH:mm');
  return (
    <Tooltip.Provider delayDuration={500}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children(id)}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content side="top" align="end" className="z-50 rounded-lg bg-text-primary px-2 py-1 text-xs text-white shadow-dropdown">
            {time}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
      <span id={id} className="sr-only">Sent at {time}</span>
    </Tooltip.Provider>
  );
}
