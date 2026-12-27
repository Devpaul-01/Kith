import type { QueryClient } from '@tanstack/react-query';
import { KEYS } from '@/constants/queryKeys';

/**
 * Raising or resolving a dispute changes a ledger entry (and may add a
 * reversal), so every view derived from that money is stale: the dispute lists,
 * the container (ledger, summary, cycles), the container list, the dashboard and
 * member contribution totals.
 */
export function invalidateAfterDisputeChange(qc: QueryClient, workspaceId: string, containerId?: string) {
  qc.invalidateQueries({ queryKey: KEYS.disputes(workspaceId) });
  qc.invalidateQueries({ queryKey: KEYS.dashboard(workspaceId) });
  if (containerId) {
    qc.invalidateQueries({ queryKey: KEYS.container(workspaceId, containerId) });
    qc.invalidateQueries({ queryKey: KEYS.containers(workspaceId), exact: true });
  } else {
    qc.invalidateQueries({ queryKey: KEYS.containers(workspaceId) });
  }
  qc.invalidateQueries({ queryKey: ['contribution', workspaceId] });
}
