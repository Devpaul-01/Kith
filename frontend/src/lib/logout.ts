// Everything the browser holds for a signed-in user is dropped here, so the
// next person to use the tab cannot see the previous user's data.
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { useAgentTurnStore } from '@/store/agentTurnStore';

/** Logout: abort any assistant reply and clear stores, storage and cached data. */
export function clearClientSession(): void {
  useAgentTurnStore.getState().reset();
  useAuthStore.getState().clear();
  useWorkspaceStore.getState().clear();
  queryClient.clear();
}

/** The refresh cookie was rejected: sign out and send the user to log in again. */
export function expireSession(): void {
  useAgentTurnStore.getState().reset();
  useAuthStore.getState().clear();
  queryClient.clear();
  window.location.href = '/login?reason=session_expired';
}
