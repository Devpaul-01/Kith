import { useEffect, useId, useRef, useState } from 'react';
import { AGENT_LIMITS } from '@/constants/agent';

export function titleError(title: string): string | null {
  const value = title.trim();
  if (!value) return 'Enter a title.';
  if ([...value].length > AGENT_LIMITS.titleChars) return `Use ${AGENT_LIMITS.titleChars} characters or fewer.`;
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'Remove unsupported characters.';
  return null;
}

/** Inline title editor: Enter or leaving the field saves, Escape cancels. */
export function RenameField({ title, onSave, onCancel }: {
  title: string; onSave: (next: string) => void; onCancel: () => void;
}) {
  const [value, setValue] = useState(title);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const id = useId();
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);

  const finish = (leaving: boolean) => {
    if (done.current) return;
    const problem = titleError(value);
    if (problem && !leaving) { setError(problem); return; }
    done.current = true;
    if (problem || value.trim() === title) onCancel();
    else onSave(value.trim());
  };

  return (
    <div className="min-w-0 flex-1">
      <input ref={input} value={value} aria-label="Conversation title" aria-invalid={Boolean(error)}
        aria-describedby={error ? id : undefined}
        onChange={(event) => { setValue(event.target.value); setError(titleError(event.target.value)); }}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); finish(false); }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); done.current = true; onCancel(); }
        }}
        className="min-h-[36px] w-full rounded-lg border border-border bg-surface-card px-2 text-base focus:outline-none focus:ring-2 focus:ring-primary lg:text-sm" />
      {error && <p id={id} className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}
