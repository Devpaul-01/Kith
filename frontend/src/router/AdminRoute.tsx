import { useEffect, useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { ErrorState } from '@/components/ui/ErrorState';
import { Spinner } from '@/components/ui/Spinner';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { useWorkspaceStore } from '@/store/workspaceStore';

const ROLE_WAIT_MS = 10_000;

export function AdminRoute() {
  const isAdmin = useIsAdmin();
  // After a page load only the workspace id is restored; the role arrives from
  // WorkspaceGuard. Deciding before then would bounce admins off their pages.
  const roleUnknown = useWorkspaceStore((s) => Boolean(s.activeWorkspaceId) && !s.member);
  const [overdue, setOverdue] = useState(false);

  useEffect(() => {
    if (!roleUnknown) return;
    const timer = setTimeout(() => setOverdue(true), ROLE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [roleUnknown]);

  if (roleUnknown) {
    return overdue
      ? <ErrorState message="Your workspace couldn't be loaded." onRetry={() => window.location.reload()} />
      : <div className="flex h-64 items-center justify-center"><Spinner size="lg" /></div>;
  }
  if (!isAdmin) return <Navigate to="/app/dashboard" replace />;
  return <Outlet />;
}
