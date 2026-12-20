import { ADMIN_STARTER_PROMPTS, EMPTY_COPY, STARTER_PROMPTS, type StarterPrompt } from '@/constants/agent';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { AssistantMark } from './AssistantMark';

/** A new conversation: what the assistant is for, and a few ways to start. */
export function EmptyConversation({ workspaceName, disabled, onPick }: {
  workspaceName?: string; disabled: boolean; onPick: (prompt: StarterPrompt) => void;
}) {
  const admin = useIsAdmin();
  const prompts: readonly StarterPrompt[] = admin ? [...STARTER_PROMPTS, ...ADMIN_STARTER_PROMPTS] : STARTER_PROMPTS;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="assistant-empty">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-end px-4 pb-6 pt-8 sm:justify-center sm:px-6 sm:py-10">
        <AssistantMark size="lg" />
        <h2 className="mt-4 break-words text-[22px] font-semibold leading-8 tracking-[-0.015em] text-text-primary sm:text-2xl">
          What do you want to know about {workspaceName ?? 'your workspace'}?
        </h2>
        <p className="mt-1.5 max-w-[52ch] text-[15px] leading-6 text-text-secondary">
          {admin ? EMPTY_COPY.admin : EMPTY_COPY.member}
        </p>
        <ul className="mt-6 grid gap-2 sm:grid-cols-2" aria-label="Suggestions">
          {prompts.map((prompt) => (
            <li key={prompt.label} className="min-w-0">
              <button type="button" disabled={disabled} onClick={() => onPick(prompt)}
                className="flex h-full min-h-[48px] w-full items-center rounded-xl border border-border bg-surface-card px-3.5 py-2.5 text-left text-sm leading-5 text-text-primary transition-colors hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50">
                {prompt.label}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
