import { useAgentTurnStore } from '@/store/agentTurnStore';

/** Put a started sentence in the composer for the person to finish. Nothing is sent. */
export function draftInComposer(key: string, text: string) {
  const { drafts, setDraft } = useAgentTurnStore.getState();
  const kept = drafts[key]?.trim() ? `${drafts[key]}\n` : '';
  const next = `${kept}${text}`;
  setDraft(key, next);
  setTimeout(() => {
    const field = document.getElementById('assistant-composer') as HTMLTextAreaElement | null;
    field?.focus();
    field?.setSelectionRange(next.length, next.length);
  }, 0);
}
