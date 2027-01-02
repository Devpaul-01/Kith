// pages/activities/ActivitiesPage.tsx
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/axios';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { Card } from '@/components/ui/Card';
import { Spinner } from '@/components/ui/Spinner';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { formatDate, localDayEndIso, localDayStartIso, timeAgo } from '@/utils/date';
import { Filter, ChevronLeft, ChevronRight, Download } from 'lucide-react';
import showToast from '@/lib/toast';
import { Avatar } from '@/components/ui/Avatar';

interface AuditDetail {
  label: string;
  value: string;
}

interface AuditEntry {
  id: string;
  action: string;
  target_type?: string | null;
  actor_name: string;
  actor_avatar_url?: string | null;
  details: AuditDetail[];
  created_at: string;
}

interface AuditLogResponse {
  entries: AuditEntry[];
  meta: {
    pagination: {
      page: number;
      per_page: number;
      total: number;
    };
  };
}

interface AuditAction {
  value: string;
  label: string;
}

interface AuditActor {
  id: string;
  display_name: string;
  removed: boolean;
}

// Icons only. The list of actions and their names comes from the server
// (GET /audit-log/actions), so the filter cannot fall behind what gets logged.
const ACTION_ICONS: Record<string, string> = {
  'container.created': '🆕',
  'container.completed': '✅',
  'container.archived': '📦',
  'container.deleted': '🗑️',
  'container.restored': '♻️',
  'container.settings_changed': '⚙️',
  'container.participants_added': '👥',
  'container.converted_to_recurring': '🔄',
  'container.public_link_revoked': '🔒',
  'milestone.created': '🏁',
  'milestone.updated': '✏️',
  'milestone.deleted': '🗑️',
  'milestone.photo_added': '📷',
  'ledger.confirmed': '✓',
  'ledger.submitted': '📝',
  'ledger.corrected': '✏️',
  'ledger.deleted': '🗑️',
  'ledger.rejected': '✖️',
  'dispute.raised': '⚠️',
  'dispute.resolved': '✅',
  'workspace.settings_changed': '⚙️',
  'workspace.deleted': '🗑️',
  'workspace.announcement_sent': '📣',
  'member.created': '➕',
  'member.invited': '✉️',
  'member.accepted': '🤝',
  'member.removed': '🚫',
  'member.role_changed': '🔑',
  'member.deactivated': '⏸️',
  'member.reactivated': '▶️',
  'group.created': '👥',
  'group.updated': '✏️',
  'group.deleted': '🗑️',
  'group.members_added': '➕',
  'group.member_removed': '➖',
  'cycle.override_applied': '🔄',
  'task.created': '📋',
  'task.completed': '✓',
  'task.confirmed': '✅',
};

const TARGET_LABELS: Record<string, string> = {
  container: 'Container',
  container_cycle: 'Cycle',
  ledger_entry: 'Contribution',
  dispute: 'Dispute',
  group: 'Group',
  milestone: 'Milestone',
  workspace: 'Workspace',
  workspace_member: 'Member',
  invite_link: 'Invite link',
  task: 'Task',
};

const EMPTY_FILTERS = { action: '', actor: '', from: '', to: '' };
const PER_PAGE = 20;
// A large export reads the log in batches; the default 30s is for ordinary requests.
const EXPORT_TIMEOUT_MS = 120_000;

/** Fallback for an action the list has not named (or before the list has loaded). */
function humanizeAction(action: string): string {
  return action
    .split(/[._]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function filterParams(filters: typeof EMPTY_FILTERS): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.action) params.set('action', filters.action);
  if (filters.actor) params.set('actor_member_id', filters.actor);
  const from = localDayStartIso(filters.from);
  const to = localDayEndIso(filters.to);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params;
}

export default function ActivitiesPage() {
  const { workspaceId } = useWorkspace();
  // Filters, page and export notice belong to one workspace. Remounting on a switch means
  // an actor picked in one workspace is never sent to another.
  return <ActivitiesView key={workspaceId} workspaceId={workspaceId} />;
}

function ActivitiesView({ workspaceId }: { workspaceId: string }) {
  const isAdmin = useIsAdmin();
  const enabled = !!workspaceId;
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false); // state updates too late to stop a double click
  const [exportNotice, setExportNotice] = useState('');

  const { data, isLoading, isError, refetch } = useQuery<AuditLogResponse>({
    queryKey: ['audit-log', workspaceId, isAdmin, page, filters.action, filters.actor, filters.from, filters.to],
    queryFn: async () => {
      const params = filterParams(filters);
      params.set('page', page.toString());
      params.set('per_page', PER_PAGE.toString());
      const response = await api.get(`/v1/workspaces/${workspaceId}/audit-log?${params.toString()}`);
      return response.data;
    },
    enabled,
    // An audit trail has to show what just happened, so never serve it from cache unchecked.
    staleTime: 0,
  });

  const actionsQuery = useQuery<{ actions: AuditAction[] }>({
    queryKey: ['audit-actions', workspaceId, isAdmin],
    queryFn: async () => (await api.get(`/v1/workspaces/${workspaceId}/audit-log/actions`)).data,
    enabled,
    staleTime: 600_000,
  });

  const actorsQuery = useQuery<{ actors: AuditActor[] }>({
    queryKey: ['audit-actors', workspaceId],
    queryFn: async () => (await api.get(`/v1/workspaces/${workspaceId}/audit-log/actors`)).data,
    enabled: enabled && isAdmin,
    staleTime: 0,
  });

  const actions = actionsQuery.data?.actions ?? [];
  const actors = actorsQuery.data?.actors ?? [];
  const entries = data?.entries || [];
  const total = data?.meta?.pagination?.total || 0;
  const totalPages = Math.ceil(total / PER_PAGE);
  const activeFilterCount = Object.values(filters).filter(Boolean).length;

  // The list can shrink under the current page (or a page can be out of range): step back
  // to the last page that exists instead of showing an empty one.
  useEffect(() => {
    if (!data) return;
    const lastPage = Math.max(1, totalPages);
    if (page > lastPage) setPage(lastPage);
  }, [data, page, totalPages]);

  const actionName = (action: string) =>
    actions.find((a) => a.value === action)?.label ?? humanizeAction(action);

  // A new filter is a new result list, so it starts at its first page. Both updates are
  // batched, which also means no request for the old page with the new filter.
  const updateFilter = (key: keyof typeof EMPTY_FILTERS) =>
    (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      const { value } = e.target;
      setFilters((current) => ({ ...current, [key]: value }));
      setPage(1);
      setExportNotice('');
    };

  const handleResetFilters = () => {
    setFilters(EMPTY_FILTERS);
    setPage(1);
    setExportNotice('');
  };

  const handleExport = async () => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    setExportNotice('');
    try {
      const response = await api.get(
        `/v1/workspaces/${workspaceId}/audit-log/export?${filterParams(filters).toString()}`,
        { responseType: 'blob', timeout: EXPORT_TIMEOUT_MS },
      );

      const url = URL.createObjectURL(response.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `audit-log-${formatDate(new Date().toISOString())}.csv`;
      a.click();
      URL.revokeObjectURL(url);

      if (response.headers['x-truncated'] === 'true') {
        const exported = Number(response.headers['x-exported-count']).toLocaleString('en-US');
        const matching = Number(response.headers['x-total-count']).toLocaleString('en-US');
        setExportNotice(
          `This file holds only the newest ${exported} of ${matching} matching entries. Narrow the date range and export again to get the rest.`,
        );
      } else {
        showToast.success('Export downloaded');
      }
    } catch {
      showToast.error('Failed to export');
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-text-primary">Activities</h1>
          <p className="text-sm text-text-secondary mt-0.5">
            {isAdmin ? 'Complete audit log of all actions in this workspace' : 'Recent happenings in your workspace'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setShowFilters(!showFilters)}
            aria-expanded={showFilters}
            aria-controls="activity-filters"
            aria-label={activeFilterCount ? `Filters (${activeFilterCount} active)` : 'Filters'}
          >
            <Filter size={14} className="mr-1" aria-hidden="true" /> Filters
            {activeFilterCount > 0 && (
              <span
                data-testid="active-filter-count"
                aria-hidden="true"
                className="inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold text-white"
              >
                {activeFilterCount}
              </span>
            )}
          </Button>
          {isAdmin && (
            <Button size="sm" variant="secondary" onClick={handleExport} loading={exporting}>
              <Download size={14} className="mr-1" aria-hidden="true" /> Export
            </Button>
          )}
        </div>
      </div>

      {exportNotice && (
        <div role="status" className="rounded-lg border border-border bg-surface-alt p-3 text-sm text-text-primary">
          {exportNotice}
        </div>
      )}

      {/* Filters */}
      <div id="activity-filters" hidden={!showFilters}>
        {showFilters && (
          <Card className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <Select
                label="Action"
                options={[{ value: '', label: 'All Actions' }, ...actions]}
                value={filters.action}
                onChange={updateFilter('action')}
                error={actionsQuery.isError ? 'Could not load the list of actions' : undefined}
              />
              {isAdmin && (
                <Select
                  label="Actor"
                  options={[
                    { value: '', label: 'All Actors' },
                    ...actors.map((a) => ({
                      value: a.id,
                      label: a.removed ? `${a.display_name} (removed)` : a.display_name,
                    })),
                  ]}
                  value={filters.actor}
                  onChange={updateFilter('actor')}
                  error={actorsQuery.isError ? 'Could not load the list of people' : undefined}
                />
              )}
              <Input label="From Date" type="date" value={filters.from} onChange={updateFilter('from')} />
              <Input label="To Date" type="date" value={filters.to} onChange={updateFilter('to')} />
            </div>
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={handleResetFilters}>
                Reset Filters
              </Button>
            </div>
          </Card>
        )}
      </div>

      {/* Loading */}
      {isLoading && (
        <div role="status" className="flex justify-center py-16">
          <Spinner size="lg" />
          <span className="sr-only">Loading activities</span>
        </div>
      )}

      {/* Error: a failed load must never look like an empty log */}
      {isError && (
        <div role="alert" className="text-center py-8 text-text-secondary border border-dashed border-border rounded-lg">
          <p className="text-lg mb-1 text-text-primary">
            {data ? "Couldn't refresh activities" : "Couldn't load activities"}
          </p>
          <p className="text-sm mb-3">
            {data ? 'What you see below may be out of date.' : 'Check your connection and try again.'}
          </p>
          <Button size="sm" variant="secondary" onClick={() => refetch()}>
            Retry
          </Button>
        </div>
      )}

      {/* Empty State */}
      {!isLoading && !isError && entries.length === 0 && (
        <div className="text-center py-16 text-text-secondary border border-dashed border-border rounded-lg">
          <p className="text-lg mb-2">No activities found</p>
          <p className="text-sm">Try adjusting your filters or check back later.</p>
        </div>
      )}

      {/* Activity List */}
      {!isLoading && entries.length > 0 && (
        <ul className="space-y-3" aria-label="Activity log">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="bg-white border border-border rounded-xl p-4 hover:shadow-sm transition-shadow"
            >
              <div className="flex items-start gap-3">
                <div className="text-2xl" aria-hidden="true">
                  {ACTION_ICONS[entry.action] || '📌'}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <p className="font-medium text-text-primary">
                      {actionName(entry.action)}
                    </p>
                    <span className="text-xs text-text-secondary">
                      {timeAgo(entry.created_at)}
                    </span>
                  </div>
                  <p className="text-sm text-text-secondary mt-1">
                    by <Avatar src={entry.actor_avatar_url} name={entry.actor_name} size="xs" decorative className="align-middle mr-1" /><span className="font-medium text-text-primary break-words">{entry.actor_name}</span>
                    {entry.target_type && (
                      <span data-testid="target-type">
                        {' · '}
                        {TARGET_LABELS[entry.target_type] ?? humanizeAction(entry.target_type)}
                      </span>
                    )}
                  </p>
                  {entry.details?.length > 0 && (
                    <dl className="mt-2 text-xs bg-surface-alt rounded-lg p-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                      {entry.details.map((d, i) => (
                        <div key={`${d.label}-${i}`} className="contents">
                          <dt className="text-text-secondary">{d.label}</dt>
                          <dd className="text-text-primary break-words min-w-0">{d.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  <p className="text-xs text-text-secondary mt-2">
                    {formatDate(entry.created_at)}
                  </p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Pagination */}
      {totalPages > 1 && page <= totalPages && (
        <nav aria-label="Activity pages" className="flex items-center justify-between flex-wrap gap-2 pt-4">
          <p className="text-sm text-text-secondary">
            Showing {((page - 1) * PER_PAGE) + 1} to {Math.min(page * PER_PAGE, total)} of {total} entries
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
            >
              <ChevronLeft size={14} aria-hidden="true" /> Previous
            </Button>
            <span className="text-sm text-text-secondary px-2">
              Page {page} of {totalPages}
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
            >
              Next <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
