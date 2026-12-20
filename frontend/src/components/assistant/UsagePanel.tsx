import { Gauge } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { formatResetTime } from '@/constants/agent';
import { useAgentUsage } from '@/hooks/useAgentUsage';
import { useIsAdmin } from '@/hooks/useIsAdmin';

/** Admins only: who has used how much of today's assistant allowance. The server decides who gets the list. */
export function UsagePanel({ workspaceId }: { workspaceId: string }) {
  const isAdmin = useIsAdmin();
  const usage = useAgentUsage(workspaceId);
  const [open, setOpen] = useState(false);
  const panel = useId();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) { if (event.key === 'Escape') setOpen(false); return; }
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);

  if (!isAdmin || !usage.data?.available) return null;
  const { workspace, resets_at, members = [] } = usage.data;

  return (
    <div ref={root} className="relative">
      <button type="button" aria-label="Assistant usage" aria-expanded={open} aria-controls={panel}
        onClick={() => setOpen((value) => !value)}
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg text-text-secondary hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 xl:h-9 xl:w-9">
        <Gauge size={18} aria-hidden="true" />
      </button>
      {open && (
        <div id={panel} role="region" aria-label="Assistant usage" data-testid="assistant-usage-panel"
          className="absolute right-0 top-full z-20 mt-1 w-72 rounded-xl border border-border bg-surface-card p-3 shadow-lg">
          <p className="text-sm font-semibold text-text-primary">{workspace.used_pct}% of today's allowance used</p>
          <p className="mt-0.5 text-xs text-text-secondary">Resets {formatResetTime(resets_at)}. Each member can use up to their own share.</p>
          {members.length === 0 ? (
            <p className="mt-3 text-xs text-text-secondary">No one has used the assistant yet.</p>
          ) : (
            <ul className="mt-3 space-y-2.5">
              {members.map((member) => (
                <li key={member.member_id} data-testid="assistant-usage-member">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="min-w-0 truncate font-medium text-text-primary">{member.display_name}</span>
                    <span className="flex-shrink-0 text-text-secondary">{member.share_used_pct}% of their share</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100"
                    role="progressbar" aria-label={`${member.display_name}'s share used`}
                    aria-valuemin={0} aria-valuemax={100} aria-valuenow={member.share_used_pct}>
                    <div className={member.share_used_pct >= 80 ? 'h-full bg-amber-500' : 'h-full bg-primary'}
                      style={{ width: `${member.share_used_pct}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
