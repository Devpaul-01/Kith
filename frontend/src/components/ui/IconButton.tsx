import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/utils/cn';

const TONES = {
  neutral: 'hover:bg-slate-100 hover:text-text-primary',
  primary: 'hover:bg-blue-50 hover:text-primary',
  success: 'hover:bg-green-50 hover:text-success-text',
  warning: 'hover:bg-amber-50 hover:text-warning-text',
  danger: 'hover:bg-red-50 hover:text-danger-text',
};

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  /** Required: what the button does. It is the accessible name and the tooltip. */
  label: string;
  tone?: keyof typeof TONES;
  children: ReactNode;
}

/** An icon-only action. 36px with a mouse, 44px on touch screens. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, tone = 'neutral', className, children, type = 'button', title, ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={title ?? label}
      className={cn(
        'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-text-secondary [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11',
        'transition duration-150 active:scale-95 motion-reduce:transform-none',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        'disabled:cursor-not-allowed disabled:opacity-50',
        TONES[tone],
        className,
      )}
      {...props}
    >
      {children}
    </button>
  ),
);
IconButton.displayName = 'IconButton';
