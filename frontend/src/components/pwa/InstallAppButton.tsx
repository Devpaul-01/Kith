import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useInstallOffer } from '@/hooks/useInstallOffer';

interface Props {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'secondary' | 'ghost';
  fullWidth?: boolean;
  /** Icon only below the `sm` breakpoint, for crowded headers. */
  compact?: boolean;
  className?: string;
}

/**
 * "Install app" button. Renders nothing when Kith is already installed or the
 * browser can't install it, so it can be dropped into any header or menu.
 * Chromium shows the browser's install dialog; iPhone/iPad (which has no install
 * API) shows the Add to Home Screen steps instead.
 */
export function InstallAppButton({ size = 'sm', variant = 'secondary', fullWidth, compact, className }: Props) {
  const { kind, install } = useInstallOffer();
  const [showIosSteps, setShowIosSteps] = useState(false);

  if (!kind) return null;

  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant}
        fullWidth={fullWidth}
        className={className}
        onClick={() => { if (kind === 'native') void install(); else setShowIosSteps(true); }}
      >
        <Download size={16} aria-hidden="true" />
        <span className={compact ? 'sr-only sm:not-sr-only' : undefined}>Install app</span>
      </Button>

      {kind === 'ios' && (
        <Modal
          open={showIosSteps}
          onClose={() => setShowIosSteps(false)}
          title="Add Kith to your Home Screen"
          description="Open Kith like any other app, and turn on push notifications."
          size="sm"
        >
          <ol className="list-decimal space-y-2 pl-5 text-sm text-text-primary">
            <li>Tap the <strong>Share</strong> button in Safari’s toolbar.</li>
            <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
            <li>Tap <strong>Add</strong>, then open Kith from your Home Screen.</li>
          </ol>
          <div className="mt-5 flex justify-end">
            <Button size="sm" onClick={() => setShowIosSteps(false)}>Got it</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
