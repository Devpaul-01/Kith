import { ArrowDown } from 'lucide-react';
import { cn } from '@/utils/cn';

/** Brings the reader back to the newest message once they have scrolled up. */
export function JumpToLatest({ visible, streaming, onClick }: { visible: boolean; streaming?: boolean; onClick: () => void }) {
  if (!visible) return null;
  return (
    <button type="button" onClick={onClick}
      className="absolute bottom-4 left-1/2 z-10 inline-flex min-h-[36px] -translate-x-1/2 animate-rise-in items-center gap-1.5 rounded-full border border-border bg-surface-card pl-3 pr-3.5 text-[13px] font-medium text-text-primary shadow-dropdown hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 motion-reduce:animate-none [@media(pointer:coarse)]:min-h-[44px]">
      <ArrowDown size={14} aria-hidden="true" />
      Jump to latest
      {streaming && <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full bg-accent motion-safe:animate-activity')} />}
    </button>
  );
}
