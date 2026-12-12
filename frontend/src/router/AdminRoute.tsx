import { useEffect, useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { workspaceService } from '@/services/workspace.service';
import { Spinner } from '@/components/ui/Spinner';
import type { Workspace, WorkspaceMember } from '@/types/models';

/**
 * Admin-only area. The member record is not persisted across a page reload, so
 * on a hard refresh of an admin URL `member` is null until the workspace is
 * fetched. Deciding "not an admin" in that window used to bounce real admins
 * to the dashboard, so we wait for the membership before deciding.
 */
export function AdminRoute() {
  const isAdmin = useIsAdmin();
  const member = useWorkspaceStore(s => s.member);
  const activeWorkspaceId = useWorkspaceStore(s => s.activeWorkspaceId);
  const setWorkspace = useWorkspaceStore(s => s.setWorkspace);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (member || !activeWorkspaceId) return;
    let cancelled = false;
    workspaceService.get(activeWorkspaceId)
      .then((d: unknown) => {
        const { workspace, current_member } = d as { workspace: Workspace; current_member: WorkspaceMember };
        if (cancelled) return;
        if (workspace && current_member) setWorkspace(workspace, current_member);
        else setFailed(true);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [member, activeWorkspaceId, setWorkspace]);

  if (!member && !failed && activeWorkspaceId) {
    return <div className="flex justify-center py-16" role="status" aria-label="Loading"><Spinner size="lg" /></div>;
  }
  if (!isAdmin) return <Navigate to="/app/dashboard" replace />;
  return <Outlet />;
}
