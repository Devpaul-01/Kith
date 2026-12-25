import { useEffect } from 'react';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { isWorkspaceGone } from '@/utils/workspaceAccess';

/** Drops the active workspace when a query shows the user can no longer open it. */
export function useLeaveIfWorkspaceGone(error: unknown, workspaceId: string) {
  const leave = useWorkspaceStore((s) => s.leaveLostWorkspace);
  useEffect(() => {
    if (isWorkspaceGone(error)) leave(workspaceId);
  }, [error, workspaceId, leave]);
}
