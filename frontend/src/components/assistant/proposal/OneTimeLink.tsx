import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/Button';

/** Shows a bearer link once. It is never stored by the app or the server, so it cannot be shown again. */
export function OneTimeLink({ url, expiresAt, kind = 'invite', onDismiss }: {
  url: string; expiresAt?: string; kind?: 'invite' | 'public'; onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // The field below is selectable, so the link can still be copied by hand.
    }
  };
  const expires = new Date(expiresAt ?? '');
  return (
    <div role="status" className="space-y-2 rounded-md border border-border p-3">
      <p className="text-sm text-text-primary">
        <strong>Copy this {kind} link now.</strong> It will not be shown again
        {Number.isNaN(expires.getTime()) ? '.' : `, and it expires on ${expires.toLocaleDateString()}.`}
      </p>
      <input
        readOnly
        value={url}
        aria-label={kind === 'invite' ? 'Invite link' : 'Public link'}
        onFocus={(event) => event.currentTarget.select()}
        className="w-full rounded-md border border-border bg-transparent px-2 py-1 text-sm text-text-primary"
      />
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" onClick={() => void copy()}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy link'}
        </Button>
        <Button size="sm" variant="secondary" onClick={onDismiss}>Done</Button>
      </div>
    </div>
  );
}
