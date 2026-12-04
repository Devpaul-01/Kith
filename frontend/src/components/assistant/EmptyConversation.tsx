import { ADMIN_STARTER_PROMPTS, STARTER_PROMPTS } from '@/constants/agent';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { AssistantMark } from './AssistantMark';

export function EmptyConversation({ workspaceName, disabled, onPick }: {
  workspaceName?: string; disabled: boolean; onPick: (text: string) => void;
}) {
  const admin = useIsAdmin();
  const prompts: readonly string[] = admin ? [...STARTER_PROMPTS, ...ADMIN_STARTER_PROMPTS] : STARTER_PROMPTS;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="assistant-empty">
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center gap-4 px-4 py-8 sm:px-6">
        <AssistantMark />
        <div>
          <h2 className="break-words text-xl font-semibold text-text-primary">
            What do you want to know about {workspaceName ?? 'your workspace'}?
          </h2>
          <p className="mt-1 text-sm text-text-secondary">
            Ask about tasks, contributions or members. Changes always wait for your approval.
          </p>
        </div>
        <ul className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap">
          {prompts.map((prompt) => (
            <li key={prompt}>
              <button type="button" disabled={disabled} onClick={() => onPick(prompt)}
                className="min-h-[44px] rounded-xl border border-border bg-surface-card px-3.5 py-2 text-left text-sm text-text-primary hover:border-primary hover:bg-primary-light/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50">
                {prompt}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
