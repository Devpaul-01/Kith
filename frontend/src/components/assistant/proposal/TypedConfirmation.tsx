import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { confirmVerb } from './presenters';

const PHRASE = 'confirm';

export function TypedConfirmation({ tool, pending, disabled, onConfirm, onReject }: {
  tool: string; pending: boolean; disabled: boolean; onConfirm: () => void; onReject: () => void;
}) {
  const [typed, setTyped] = useState('');
  const id = useId();
  const ready = typed === PHRASE;
  return (
    <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (ready && !disabled) onConfirm(); }}>
      <label htmlFor={id} className="block text-sm text-text-primary">
        Type <strong>{PHRASE}</strong> to {confirmVerb(tool)}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input id={id} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off"
          autoCapitalize="off" autoCorrect="off" spellCheck={false}
          className="min-h-[44px] w-full rounded-xl border border-border px-3.5 text-base focus:outline-none focus:ring-2 focus:ring-primary sm:flex-1 sm:text-sm" />
        <div className="flex gap-2">
          <Button type="button" variant="secondary" onClick={onReject} disabled={disabled} className="min-h-[44px] flex-1">Reject</Button>
          <Button type="submit" variant="danger" loading={pending} disabled={!ready || disabled} className="min-h-[44px] flex-1">Confirm</Button>
        </div>
      </div>
    </form>
  );
}
