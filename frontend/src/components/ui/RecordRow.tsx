import type { ReactNode } from 'react';
import { cn } from '@/utils/cn';

interface Props {
  leading?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  /** An already formatted figure. Shown with tabular digits so amounts line up. */
  amount?: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/** One line of the record: who, what, how much, where it stands, and what can be done. */
export function RecordRow({ leading, title, meta, amount, status, actions, className }: Props) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-border bg-white p-4 sm:flex-nowrap', className)}>
      {leading}
      <div className="min-w-0 flex-1">
        <div className="break-words text-sm font-semibold text-text-primary">{title}</div>
        {meta && <div className="mt-0.5 text-xs text-text-secondary">{meta}</div>}
      </div>
      {amount !== undefined && <div className="text-right text-sm font-bold tabular-nums text-text-primary">{amount}</div>}
      {(status || actions) && (
        <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
          {status}
          {actions && <div className="flex items-center gap-0.5">{actions}</div>}
        </div>
      )}
    </div>
  );
}
