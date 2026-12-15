import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { authService } from '@/services/auth.service';
import { useAuthStore } from '@/store/authStore';
import { useWorkspaceStore } from '@/store/workspaceStore';

/**
 * Signs the user out. Local state is cleared and the user is sent to /login
 * whether or not the server call succeeds, so a flaky connection can never
 * leave someone stuck "logged in" on a device they meant to leave.
 */
export function useLogout() {
  const nav = useNavigate();
  const clearAuth = useAuthStore((s) => s.clear);
  const clearWorkspace = useWorkspaceStore((s) => s.clear);

  const mutation = useMutation({
    mutationFn: () => authService.logout(),
    onSettled: () => {
      clearAuth();
      clearWorkspace();
      nav('/login');
    },
  });

  return { logout: () => mutation.mutate(), isLoggingOut: mutation.isPending };
}
