import type { ReactNode } from 'react';
import { cn } from '@/utils/cn';

// Two widths only, so titles stop jumping sideways between screens.
const WIDTHS = { form: 'max-w-3xl', default: 'max-w-5xl' };

export function Page({ width = 'default', className, children }: { width?: keyof typeof WIDTHS; className?: string; children: ReactNode }) {
  return <div className={cn('mx-auto w-full space-y-5 p-4 sm:p-6', WIDTHS[width], className)}>{children}</div>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h1 className="break-words text-xl font-bold tracking-tight text-text-primary sm:text-2xl">{title}</h1>
        {description && <p className="mt-0.5 text-sm text-text-secondary">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
