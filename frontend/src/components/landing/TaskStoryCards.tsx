import { CheckCircle2, Circle, Clock } from 'lucide-react';
import { FamilyAvatar } from './FamilyAvatar';
import { cn } from '@/utils/cn';

const STORIES = [
  {
    name: 'Grace Adeyemi',
    task: 'Confirm the caterer',
    detail: 'Grace owns it, with a due date. The committee can see it is under way without asking her.',
    status: 'in_progress' as const,
  },
  {
    name: 'Esther Adeyemi',
    task: 'Call relatives in Lagos',
    detail: 'Esther adds a completion note and an admin confirms it, so nobody makes the same calls twice.',
    status: 'completed' as const,
  },
  {
    name: 'Daniel Adeyemi',
    task: 'Book the canopies',
    detail: 'It stays on the event list until it is done, and is marked overdue if the date passes.',
    status: 'pending' as const,
  },
];

const STATUS_META = {
  completed: { icon: CheckCircle2, label: 'Completed', className: 'text-success bg-success/10' },
  in_progress: { icon: Clock, label: 'In progress', className: 'text-warning bg-warning/10' },
  pending: { icon: Circle, label: 'Not started', className: 'text-text-secondary bg-slate-100' },
};

export function TaskStoryCards() {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {STORIES.map((s) => {
        const meta = STATUS_META[s.status];
        const Icon = meta.icon;
        return (
          <div key={s.task} className="flex h-full flex-col rounded-2xl border border-border bg-white p-5 shadow-card">
            <div className="flex items-center gap-2.5">
              <FamilyAvatar name={s.name} size="sm" />
              <p className="text-sm font-semibold text-text-primary">{s.name}</p>
            </div>
            <p className="mt-3 text-base font-bold text-text-primary">{s.task}</p>
            <p className="mt-1.5 text-sm leading-relaxed text-text-secondary flex-1">{s.detail}</p>
            <span className={cn('mt-4 inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold', meta.className)}>
              <Icon size={12} />
              {meta.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}
