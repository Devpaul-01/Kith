import React from 'react';
import { AlertCircle } from 'lucide-react';
import { Button } from './Button';
import { cn } from '@/utils/cn';

interface Props { title?: string; message?: string; onRetry?: () => void; retryLabel?: string; className?: string }

/** What failed, what to do about it, and a way to try again. Never shows a raw error. */
export function ErrorState({ title, message = 'Something went wrong.', onRetry, retryLabel = 'Try again', className }: Props) {
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center gap-2 px-4 py-14 text-center', className)}>
      <div aria-hidden="true" className="mb-2 flex h-16 w-16 items-center justify-center rounded-full bg-red-50 text-danger-text">
        <AlertCircle size={28} />
      </div>
      {title && <p className="font-semibold text-text-primary">{title}</p>}
      <p className="max-w-sm text-sm text-text-secondary">{message}</p>
      {onRetry && <Button variant="secondary" size="sm" className="mt-3" onClick={onRetry}>{retryLabel}</Button>}
    </div>
  );
}

interface EBProps { children: React.ReactNode }
interface EBState { hasError: boolean }

export class ErrorBoundary extends React.Component<EBProps, EBState> {
  state: EBState = { hasError: false };
  static getDerivedStateFromError(): EBState { return { hasError: true }; }
  componentDidCatch(err: Error) { console.error('[ErrorBoundary]', err); }
  render() {
    if (this.state.hasError) return <ErrorState onRetry={() => this.setState({ hasError: false })} />;
    return this.props.children;
  }
}
