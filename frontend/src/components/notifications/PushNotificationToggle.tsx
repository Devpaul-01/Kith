import { usePushNotifications } from '@/hooks/usePushNotifications';
import { describePushState } from './pushToggleCopy';
import { Spinner } from '@/components/ui/Spinner';
import { PushTestButton } from './PushTestButton';
import { cn } from '@/utils/cn';

/**
 * The single place push is turned on or off. Turning it on is the only thing
 * in the app that shows the browser's notification prompt, and only in
 * response to a tap on this switch.
 */
export function PushNotificationToggle({ className }: { className?: string }) {
  const push = usePushNotifications();
  const view = describePushState(push);
  const disabled = !view.interactive || push.busy;

  return (
    <div className={cn('py-3 border-b border-border last:border-0', className)}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p id="push-toggle-label" className="text-sm font-medium text-text-primary">Push notifications</p>
          <p id="push-toggle-desc" className="text-xs text-text-secondary">{view.description}</p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {push.busy && <Spinner size="sm" />}
          <button
            type="button"
            role="switch"
            aria-checked={view.checked}
            aria-labelledby="push-toggle-label"
            aria-describedby="push-toggle-desc"
            disabled={disabled}
            onClick={() => (view.checked ? push.disable() : push.enable())}
            className={cn(
              'relative w-11 h-6 rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
              view.checked ? 'bg-primary' : 'bg-slate-200',
              disabled && 'opacity-50 cursor-not-allowed',
            )}
          >
            <span className={cn('absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform', view.checked && 'translate-x-5')} />
          </button>
        </div>
      </div>
      {view.checked && <PushTestButton />}
      {view.note && (
        <p
          role={view.noteTone === 'warning' ? 'alert' : undefined}
          className={cn('mt-2 text-xs', view.noteTone === 'warning' ? 'text-amber-700' : 'text-text-secondary')}
        >
          {view.note}
        </p>
      )}
    </div>
  );
}
