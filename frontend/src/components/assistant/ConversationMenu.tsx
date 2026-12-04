import * as Menu from '@radix-ui/react-dropdown-menu';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useRef } from 'react';
import { cn } from '@/utils/cn';

const item = 'flex min-h-[40px] cursor-pointer select-none items-center gap-2 rounded-lg px-3 text-sm outline-none data-[highlighted]:bg-slate-100 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50';

export function ConversationMenu({ label, deleteDisabled, onRename, onDelete, className }: {
  label: string; deleteDisabled: boolean; onRename: () => void; onDelete: () => void; className?: string;
}) {
  const renaming = useRef(false);
  return (
    <Menu.Root>
      <Menu.Trigger aria-label={label}
        className={cn('flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg text-text-secondary hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40', className)}>
        <MoreHorizontal size={18} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" sideOffset={4}
          className="z-50 min-w-[160px] rounded-xl border border-border bg-surface-card p-1 shadow-dropdown"
          // The rename field takes focus itself.
          onCloseAutoFocus={(event) => { if (renaming.current) { event.preventDefault(); renaming.current = false; } }}>
          <Menu.Item className={item} onSelect={() => { renaming.current = true; onRename(); }}>
            <Pencil size={15} aria-hidden="true" />Rename
          </Menu.Item>
          <Menu.Item className={cn(item, 'text-red-700')} disabled={deleteDisabled} onSelect={onDelete}>
            <Trash2 size={15} aria-hidden="true" />Delete
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
