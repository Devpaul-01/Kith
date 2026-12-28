import { useParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { draftInComposer } from '@/lib/composerDraft';
import { conversationKey } from '@/store/agentTurnStore';
import type { Proposal } from '@/types/agent';

/**
 * What people usually do next after creating an event or pool. Each button only
 * starts a message naming it; the assistant still asks and shows a card as usual.
 */
export function NextSteps({ proposal }: { proposal: Proposal }) {
  const { conversationId } = useParams();
  if (proposal.tool !== 'create_container') return null;
  const { name, container_type: type, enable_money: money, enable_tasks: tasks } = proposal.after;
  if (typeof name !== 'string' || !name) return null;
  const steps = [
    { label: 'Add participants', text: `Add these participants to "${name}": ` },
    ...(money && type === 'event' ? [{ label: 'Set a target', text: `Set a target in "${name}" for ` }] : []),
    ...(tasks ? [{ label: 'Add a task', text: `Add a task to "${name}": ` }] : []),
  ];
  return (
    <div className="flex w-full flex-wrap gap-2" aria-label="Next steps">
      {steps.map((step) => (
        <Button key={step.label} size="sm" variant="secondary" className="min-h-[44px] lg:min-h-[36px]"
          onClick={() => draftInComposer(conversationKey(conversationId ?? null), step.text)}>{step.label}</Button>
      ))}
    </div>
  );
}
