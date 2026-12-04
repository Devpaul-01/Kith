import { ArrowDown } from 'lucide-react';

export function JumpToLatest({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  if (!visible) return null;
  return (
    <button type="button" onClick={onClick}
      className="absolute bottom-3 left-1/2 inline-flex min-h-[36px] -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-surface-card px-3 text-sm font-medium text-text-primary shadow-dropdown focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
      <ArrowDown size={14} aria-hidden="true" />Jump to latest
    </button>
  );
}
