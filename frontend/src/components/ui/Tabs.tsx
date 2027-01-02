import type { KeyboardEvent } from 'react';
import { cn } from '@/utils/cn';
import { ScrollRow } from './ScrollRow';

interface Tab { id: string; label: string }
interface Props { tabs: Tab[]; activeTab: string; onChange: (id: string) => void; className?: string }

export function Tabs({ tabs, activeTab, onChange, className }: Props) {
  // The tab pattern: Tab enters the list once, arrows move between tabs.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next = ({ ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last } as Record<string, number>)[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onChange(tabs[next].id);
    e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <ScrollRow role="tablist" wrapperClassName={cn('max-w-full rounded-xl bg-slate-100', className)} className="gap-1 p-1">
      {tabs.map((t, index) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={activeTab === t.id}
          tabIndex={activeTab === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => onKeyDown(e, index)}
          className={cn(
            'min-h-9 flex-auto shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-all [@media(pointer:coarse)]:min-h-11',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
            activeTab === t.id ? 'bg-white text-text-primary shadow-sm' : 'text-text-secondary hover:text-text-primary',
          )}
        >
          {t.label}
        </button>
      ))}
    </ScrollRow>
  );
}
