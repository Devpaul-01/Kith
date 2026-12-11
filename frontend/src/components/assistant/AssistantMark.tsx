import { cn } from '@/utils/cn';

/** Kith's assistant: a small violet monogram beside its replies. */
export function AssistantMark({ size = 'sm', className }: { size?: 'sm' | 'lg'; className?: string }) {
  return (
    <span aria-hidden="true"
      className={cn('flex flex-shrink-0 items-center justify-center bg-accent font-bold text-white',
        size === 'lg' ? 'h-10 w-10 rounded-xl text-base' : 'h-6 w-6 rounded-[7px] text-[11px]', className)}>
      K
    </span>
  );
}

/**
 * The column an assistant reply sits in. The monogram has its own gutter from
 * 640px up; on phones it is dropped so the reply gets the full width.
 */
export function AssistantRow({ children, quiet = false, className, ...props }: {
  children: React.ReactNode; quiet?: boolean;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cn('flex items-start gap-3', className)}>
      <AssistantMark className={cn('mt-0.5 hidden sm:flex', quiet && 'opacity-0')} />
      <div className="min-w-0 max-w-[68ch] flex-1">{children}</div>
    </div>
  );
}
