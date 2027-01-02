// ContainerTabsFrame.tsx
//
// E2E-12: the Ledger, Tasks, Participants, Cycles and Summary tabs are separate routes, and
// only the Overview rendered the event name and the tab bar, so opening any other tab dropped
// the person's context and the way to the other tabs. This frame puts the same title + tab
// bar above each of those pages. It reads the container query the Overview already caches.
import type { ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { containerService } from '@/services/container.service';
import { KEYS } from '@/constants/queryKeys';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { Badge } from '@/components/ui/Badge';
import { ScrollRow } from '@/components/ui/ScrollRow';
import { cn } from '@/utils/cn';

export interface ContainerTab { id: string; label: string; path: string }

/** One definition of the tabs, shared by the Overview page and this frame. */
export function buildContainerTabs(opts: {
  moneyEnabled: boolean; tasksEnabled: boolean; isAdmin: boolean; containerType?: string;
}): ContainerTab[] {
  const { moneyEnabled, tasksEnabled, isAdmin, containerType } = opts;
  return [
    { id: 'overview', label: 'Overview', path: '' },
    ...(moneyEnabled ? [{ id: 'ledger', label: 'Ledger', path: '/ledger' }] : []),
    ...(tasksEnabled ? [{ id: 'tasks', label: 'Tasks', path: '/tasks' }] : []),
    ...(isAdmin ? [{ id: 'participants', label: 'Participants', path: '/participants' }] : []),
    ...(isAdmin && containerType === 'recurring' ? [{ id: 'cycles', label: 'Cycles', path: '/cycles' }] : []),
    { id: 'summary', label: 'Summary', path: '/summary' },
  ];
}

export function ContainerTabBar({ tabs, basePath }: { tabs: ContainerTab[]; basePath: string }) {
  const { pathname } = useLocation();
  return (
    <ScrollRow wrapperClassName="border-b border-border" role="tablist" aria-label="Container sections">
      {tabs.map((t) => {
        const active = pathname === `${basePath}${t.path}` || (t.path === '' && pathname === `${basePath}/`);
        return (
          <Link
            key={t.id}
            to={`${basePath}${t.path}`}
            role="tab"
            aria-selected={active}
            className={cn(
              'flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors sm:px-4',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
              active ? 'border-primary text-primary' : 'border-transparent text-text-secondary hover:text-text-primary',
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </ScrollRow>
  );
}

export function ContainerTabsFrame({ children }: { children: ReactNode }) {
  const { id } = useParams<{ id: string }>();
  const { workspaceId } = useWorkspace();
  const isAdmin = useIsAdmin();
  const { data } = useQuery({
    queryKey: KEYS.container(workspaceId, id!),
    queryFn: () => containerService.get(workspaceId, id!),
    enabled: !!id,
  });
  const container = (data as { container?: { name: string; status: string; enable_money?: boolean; enable_tasks?: boolean; container_type?: string } } | undefined)?.container;

  return (
    <>
      {container && (
        <div className="px-4 sm:px-6 pt-4 sm:pt-6 max-w-5xl mx-auto space-y-3">
          <div className="flex items-start justify-between gap-3">
            <h1 className="text-xl font-bold text-text-primary break-words min-w-0">{container.name}</h1>
            <Badge status={container.status} />
          </div>
          <ContainerTabBar
            tabs={buildContainerTabs({
              moneyEnabled: container.enable_money ?? false,
              tasksEnabled: container.enable_tasks ?? false,
              isAdmin,
              containerType: container.container_type,
            })}
            basePath={`/app/containers/${id}`}
          />
        </div>
      )}
      {children}
    </>
  );
}
