import { cn } from '@/utils/cn';
import type { ReactNode } from 'react';

interface Props { icon?: ReactNode; title: string; description?: string; action?: ReactNode; className?: string }

export function EmptyState({ icon, title, description, action, className }: Props) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-4 py-14 text-center', className)}>
      {icon && (
        <div aria-hidden="true" className="mb-2 flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 text-slate-500 [&>svg]:h-7 [&>svg]:w-7">
          {icon}
        </div>
      )}
      <p className="font-semibold text-text-primary">{title}</p>
      {description && <p className="max-w-xs text-sm text-text-secondary">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
