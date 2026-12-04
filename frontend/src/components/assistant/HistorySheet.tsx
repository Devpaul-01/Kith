import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

/** The conversation list as a sheet on screens too narrow for a column. */
export function HistorySheet({ open, onOpenChange, children }: {
  open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content aria-describedby={undefined}
          className="fixed left-0 top-0 z-50 flex h-dvh w-[85vw] max-w-sm flex-col bg-surface-card shadow-dropdown focus:outline-none">
          <div className="flex items-center justify-between border-b border-border px-4 py-2">
            <Dialog.Title className="text-sm font-semibold text-text-primary">Conversation history</Dialog.Title>
            <Dialog.Close aria-label="Close history"
              className="flex h-11 w-11 items-center justify-center rounded-lg text-text-secondary hover:bg-slate-100">
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
