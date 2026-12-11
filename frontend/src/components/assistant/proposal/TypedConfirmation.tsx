import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { confirmVerb } from './presenters';

const PHRASE = 'confirm';

/** The second step of a sensitive card: the member types "confirm". */
export function TypedConfirmation({ tool, pending, disabled, onConfirm, onReject }: {
  tool: string; pending: boolean; disabled: boolean; onConfirm: () => void; onReject: () => void;
}) {
  const [typed, setTyped] = useState('');
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const ready = typed === PHRASE; // the exact word, as the server requires
  // The member just pressed Approve; the field is the next thing they need.
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  return (
    <form className="w-full space-y-2" onSubmit={(event) => { event.preventDefault(); if (ready && !disabled) onConfirm(); }}>
      <label htmlFor={id} className="block text-[13px] leading-5 text-text-primary">
        Type <strong className="font-semibold">{PHRASE}</strong> to {confirmVerb(tool)}
      </label>
      <div className="flex flex-col gap-2 min-[480px]:flex-row">
        <input ref={input} id={id} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off"
          autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="done" placeholder={PHRASE}
          className="min-h-[44px] w-full min-w-0 rounded-lg border border-border bg-white px-3 text-base placeholder:text-slate-300 focus:border-danger/60 focus:outline-none focus:ring-2 focus:ring-danger/20 min-[480px]:flex-1 lg:min-h-[36px] lg:text-sm" />
        <div className="grid grid-cols-2 gap-2 min-[480px]:flex">
          <Button type="button" size="sm" variant="secondary" onClick={onReject} disabled={disabled} className="min-h-[44px] lg:min-h-[36px]">Reject</Button>
          <Button type="submit" size="sm" variant="danger" loading={pending} disabled={!ready || disabled} className="min-h-[44px] lg:min-h-[36px]">Confirm</Button>
        </div>
      </div>
    </form>
  );
}
