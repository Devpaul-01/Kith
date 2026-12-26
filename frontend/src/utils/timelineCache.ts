import type { QueryClient } from '@tanstack/react-query';
import { KEYS } from '@/constants/queryKeys';

/** Call after any change that alters timeline entries or the dashboard's recent milestones. */
export function invalidateTimeline(qc: QueryClient, workspaceId: string) {
  qc.invalidateQueries({ queryKey: KEYS.timeline(workspaceId) });
  qc.invalidateQueries({ queryKey: KEYS.dashboard(workspaceId) });
}
