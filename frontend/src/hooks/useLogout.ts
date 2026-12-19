import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { authService } from '@/services/auth.service';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';
import showToast from '@/lib/toast';

const isRejectedAsUnauthenticated = (e: unknown) =>
  (e as { response?: { status?: number } })?.response?.status === 401;

/** Calls the server, retrying once: a dropped connection is the usual reason it fails. */
export async function logoutOnServer(): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await authService.logout();
      return true;
    } catch (e) {
      // The server already considers this session ended.
      if (isRejectedAsUnauthenticated(e)) return true;
    }
  }
  return false;
}

/**
 * Signs the user out. Local state is cleared and the user is sent to /login
 * whether or not the server call succeeds, so a flaky connection can never
 * leave someone stuck "logged in" on a device they meant to leave. If the server
 * could not be told, say so: the session stays valid there until it expires.
 */
export function useLogout() {
  const nav = useNavigate();
  const clearAuth = useAuthStore((s) => s.clear);
  const clearWorkspace = useWorkspaceStore((s) => s.clear);

  const mutation = useMutation({
    mutationFn: logoutOnServer,
    onSettled: (endedOnServer) => {
      clearAuth();
      clearWorkspace();
      nav('/login');
      if (endedOnServer === false || endedOnServer === undefined) {
        showToast.error(
          'You’re signed out here, but we couldn’t reach the server, so this session may still be open. ' +
          'When you’re back online, sign in and choose “Sign out of all devices” to be sure.',
        );
      }
    },
  });

  return { logout: () => mutation.mutate(), isLoggingOut: mutation.isPending };
}
