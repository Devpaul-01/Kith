import { usePushNotifications } from '@/hooks/usePushNotifications';
import { describePushState } from './pushToggleCopy';
import { Spinner } from '@/components/ui/Spinner';
import { Switch } from '@/components/ui/Switch';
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
          <Switch
            checked={view.checked}
            aria-labelledby="push-toggle-label"
            aria-describedby="push-toggle-desc"
            disabled={disabled}
            onCheckedChange={() => (view.checked ? push.disable() : push.enable())}
          />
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
